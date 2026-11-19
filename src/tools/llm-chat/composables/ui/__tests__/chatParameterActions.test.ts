// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
const ctx = vi.hoisted(() => ({
  type: "main",
  agent: { id: "agent-a", repositoryRevision: 1, modelId: "old" } as any,
  saveAgentDraft: vi.fn(),
  requestAction: vi.fn(),
  saveProfile: vi.fn(),
  loadProfiles: vi.fn(),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({
    getAgentById: () => ctx.agent,
    saveAgentDraft: ctx.saveAgentDraft,
    agents: [ctx.agent],
  }),
}));
vi.mock("@/composables/useWindowSyncBus", () => ({
  useWindowSyncBus: () => ({
    windowType: ctx.type,
    requestAction: ctx.requestAction,
  }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({
    getProfileById: () => ({ id: "profile", models: [{ id: "model" }] }),
    saveProfile: ctx.saveProfile,
    loadProfiles: ctx.loadProfiles,
  }),
}));
import {
  executeChatParameterAction,
  useChatParameterActions,
} from "../useChatParameterActions";
beforeEach(() => {
  vi.clearAllMocks();
  ctx.type = "main";
  ctx.agent = { id: "agent-a", repositoryRevision: 1 };
});
it("等待持久保存回执，并按接受顺序合并连续参数修改", async () => {
  let finish!: () => void;
  ctx.saveAgentDraft
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            ctx.agent.repositoryRevision = 2;
            resolve();
          };
        })
    )
    .mockResolvedValueOnce(undefined);
  const actions = useChatParameterActions();
  let accepted = false;
  const first = actions
    .updateAgent("agent-a", { modelId: "model" })
    .then(() => {
      accepted = true;
    });
  const second = actions.updateAgent("agent-a", {
    parameters: { temperature: 0.2 },
  });
  await flushPromises();
  expect(accepted).toBe(false);
  expect(ctx.saveAgentDraft).toHaveBeenCalledTimes(1);
  finish();
  await Promise.all([first, second]);
  expect(ctx.saveAgentDraft.mock.calls[1]).toEqual([
    "agent-a",
    { repositoryRevision: 2, parameters: { temperature: 0.2 } },
  ]);
});
it("失败回执交给编辑器，后续保存仍可继续", async () => {
  ctx.saveAgentDraft
    .mockRejectedValueOnce(new Error("保存冲突"))
    .mockResolvedValueOnce(undefined);
  const actions = useChatParameterActions();
  await expect(
    actions.updateAgent("agent-a", { modelId: "first" })
  ).rejects.toThrow("保存冲突");
  await expect(
    actions.updateAgent("agent-a", { modelId: "second" })
  ).resolves.toBeUndefined();
});
it("分离模型编辑只发送模型草稿与目标、基线，成功后刷新当前窗口投影", async () => {
  ctx.type = "detached-component";
  ctx.requestAction.mockResolvedValue({ result: undefined });
  await useChatParameterActions().saveModel(
    "profile",
    "model",
    { id: "model", name: "Renamed" },
    "revision-1"
  );
  expect(ctx.requestAction).toHaveBeenCalledWith("llm-chat:parameters", {
    kind: "model",
    profileId: "profile",
    modelId: "model",
    model: { id: "model", name: "Renamed" },
    expectedRevision: "revision-1",
  });
  expect(ctx.loadProfiles).toHaveBeenCalledWith(true);
  await executeChatParameterAction({
    kind: "model",
    profileId: "profile",
    modelId: "model",
    model: { id: "model", name: "Renamed" },
    expectedRevision: "revision-1",
  });
  expect(ctx.saveProfile).toHaveBeenCalledWith(
    { id: "profile", models: [{ id: "model", name: "Renamed" }] },
    { expectedRevision: "revision-1" }
  );
});
