// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { orchestrationFixture } from "./execution-fixture";
import { executionNodes as nodes } from "@/backend/chat/execution-nodes";
import { awaitWithSignal } from "../../../../../shared/async/await-with-signal";
import type { ChatAgent } from "../../../../../shared/agents/types";
import type { ChatSessionDetail } from "../../../../../shared/chat/session";
function fixture() {
  const root = {
    ...nodes.createNode({ role: "system", content: "", parentId: null }),
    id: "root",
  };
  const user = {
    ...nodes.createNode({
      role: "user",
      content: "Saved question",
      parentId: root.id,
    }),
    id: "user",
  };
  const assistant = {
    ...nodes.createNode({ role: "assistant", content: "", parentId: user.id }),
    id: "assistant",
  };
  root.childrenIds = [user.id];
  user.childrenIds = [assistant.id];
  const session: ChatSessionDetail = {
    id: "session",
    nodes: { root, user, assistant },
    rootNodeId: root.id,
    activeLeafId: assistant.id,
    updatedAt: "",
    history: [],
    historyIndex: -1,
  };
  let release!: () => void;
  const compression = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wait = vi.fn(async (_id: string, signal: AbortSignal) => {
    await awaitWithSignal(compression, signal);
    return true;
  });
  const execute = vi.fn(async () => ({
    response: { content: "answer" },
    messagesForRequest: [],
  }));
  const controller = new AbortController();
  const params = {
    session,
    assistantNode: assistant,
    pathToUserNode: [root, user],
    agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
    executionAgent: { id: "agent" } as ChatAgent,
    effectiveUserProfile: null,
    abortController: controller,
    abortControllers: new Map<string, AbortController>(),
    generatingNodes: new Set<string>(),
    consumeTextCallsLocally: false,
  };
  const pending = orchestrationFixture({
    executeSingleNode: execute,
    waitForContextCompression: wait,
  }).orchestrate(params);
  return { session, user, wait, execute, controller, params, pending, release };
}
it("waits for shared compression and rebuilds the accepted question path from the published summary", async () => {
  const state = fixture();
  await vi.waitFor(() => expect(state.wait).toHaveBeenCalledOnce());
  expect(state.execute).not.toHaveBeenCalled();
  const summary = {
    ...nodes.createNode({
      role: "assistant",
      content: "Summary",
      parentId: "root",
    }),
    id: "summary",
  };
  state.session.nodes.summary = summary;
  state.session.nodes.root.childrenIds = [summary.id];
  summary.childrenIds = ["user"];
  state.user.parentId = summary.id;
  state.release();
  expect(await state.pending).toMatchObject({ status: "complete" });
  expect(state.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      currentPathToUserNode: [state.session.nodes.root, summary, state.user],
    })
  );
  expect(state.params.generatingNodes.size).toBe(0);
});
it("cancels the waiting turn while retaining its accepted question and leaving shared compression independently resolvable", async () => {
  const state = fixture();
  await vi.waitFor(() => expect(state.wait).toHaveBeenCalledOnce());
  state.controller.abort();
  expect(await state.pending).toMatchObject({ status: "cancelled" });
  expect(state.execute).not.toHaveBeenCalled();
  expect(state.session.nodes.user.content).toMatchObject([
    { type: "text", text: "Saved question" },
  ]);
  expect(state.params.abortControllers.size).toBe(0);
  state.release();
});
it("continues from the original saved path after a cancelled compression finishes without a summary", async () => {
  const state = fixture();
  await vi.waitFor(() => expect(state.wait).toHaveBeenCalledOnce());
  state.release();
  expect(await state.pending).toMatchObject({ status: "complete" });
  expect(state.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      currentPathToUserNode: [state.session.nodes.root, state.user],
    })
  );
});
