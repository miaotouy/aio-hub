// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../../../shared/chat/content";
import { beforeEach, expect, it, vi } from "vitest";
import {
  recalculateNodeTokens,
  fillMissingTokenMetadata,
} from "../tokenMetadata";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../shared/chat/session";
const state = vi.hoisted(() => ({
  update: vi.fn(),
  flush: vi.fn(),
  apply: vi.fn(),
  warn: vi.fn(),
  volatile: new Set<string>(),
}));
vi.mock("@/services/backend-chat-token-client", () => ({
  backendChatTokenClient: { updateMetadata: state.update },
}));
vi.mock("../../composables/storage/useChatStorageSeparated", () => ({
  useChatStorageSeparated: () => ({
    flushSession: state.flush,
    applyRuntimeSession: state.apply,
  }),
}));
vi.mock("../../composables/session/useSessionManager", () => ({
  isSessionVolatile: (id: string) => state.volatile.has(id),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ warn: state.warn }),
}));
function session(id = "session") {
  return {
    index: { id, repositoryRevision: 3 } as ChatSessionIndex,
    detail: {
      id,
      repositoryRevision: 3,
      nodes: {
        user: {
          id: "user",
          role: "user",
          content: "saved text",
          attachments: [{ id: "asset", path: "private/source.txt" }],
        },
      },
    } as unknown as ChatSessionDetail,
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  state.volatile.clear();
  state.flush.mockResolvedValue(undefined);
  state.apply.mockResolvedValue(true);
});
it("flushes accepted writes before submitting saved identities and adopts the backend receipt", async () => {
  const { index, detail } = session();
  const snapshot = session();
  state.flush.mockImplementation(async () => {
    index.repositoryRevision = detail.repositoryRevision = 4;
  });
  state.update.mockResolvedValue({ updatedNodeIds: ["user"], snapshot });
  await recalculateNodeTokens(index, detail, "user");
  expect(state.update).toHaveBeenCalledWith({
    requestId: expect.any(String),
    sessionId: "session",
    expectedSessionRevision: 4,
    nodeId: "user",
  });
  expect(state.flush.mock.invocationCallOrder[0]).toBeLessThan(
    state.update.mock.invocationCallOrder[0]
  );
  expect(state.apply).toHaveBeenCalledWith(index, detail, snapshot);
});
it("keeps newer editor content and surfaces recovery when an accepted result cannot be adopted", async () => {
  const { index, detail } = session();
  state.update.mockImplementation(async () => {
    detail.nodes.user.content = textMessageParts("new local edit");
    return { updatedNodeIds: ["user"], snapshot: session() };
  });
  state.apply.mockResolvedValue(false);
  await expect(recalculateNodeTokens(index, detail, "user")).rejects.toThrow(
    "保存或导出"
  );
  expect(detail.nodes.user.content).toMatchObject([
    { type: "text", text: "new local edit" },
  ]);
  expect(detail.nodes.user.metadata).toBeUndefined();
});
it("fills loaded saved sessions sequentially, skips drafts, and continues after one session fails", async () => {
  const first = session("first"),
    second = session("second"),
    draft = session("draft");
  state.volatile.add("draft");
  state.update
    .mockRejectedValueOnce(new Error("historical asset unavailable"))
    .mockResolvedValueOnce({ updatedNodeIds: ["user"], snapshot: second });
  await fillMissingTokenMetadata([first, draft, second]);
  expect(state.update.mock.calls.map(([command]) => command.sessionId)).toEqual(
    ["first", "second"]
  );
  expect(state.warn).toHaveBeenCalledTimes(1);
  expect(state.apply).toHaveBeenCalledWith(second.index, second.detail, second);
  await expect(
    recalculateNodeTokens(draft.index, draft.detail, "user")
  ).rejects.toThrow("保存会话");
});
