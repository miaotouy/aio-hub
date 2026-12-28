// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import {
  parameterEdit,
  initLocalParams,
} from "@/tools/agent-manager/utils/parameterEdits";
import { flushPromises } from "@vue/test-utils";
const ctx = vi.hoisted(() => ({
  type: "main",
  agent: { id: "agent-a", repositoryRevision: 1, modelId: "old" } as any,
  saveAgentDraft: vi.fn(),
  requestAction: vi.fn(),
  saveProfile: vi.fn(),
  loadProfiles: vi.fn(),
  detail: { parameterOverrides: {} } as any,
  updateSession: vi.fn(),
}));
vi.mock("../../../stores/llmChatStore", () => ({
  useLlmChatStore: () => ({
    ensureSessionDetailLoaded: async () => ctx.detail,
    getSessionDetailById: () => ctx.detail,
    updateSession: ctx.updateSession,
  }),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({
    getAgentById: () => ctx.agent,
    saveAgentDraft: (
      id: string,
      edit: (current: typeof ctx.agent) => unknown
    ) => ctx.saveAgentDraft(id, edit(ctx.agent)),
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
  ctx.detail = { parameterOverrides: {} };
});

it("clears current-session thinking and repairs its whitelist when editing Agent thinking", async () => {
  ctx.agent.parameters = {
    reasoningEffort: "high",
    enabledParameters: ["reasoningEffort"],
  };
  ctx.detail.parameterOverrides = {
    reasoningEffort: "high",
    thinkingBudget: 8192,
    temperature: 0.4,
    enabledParameters: ["temperature"],
  };
  ctx.saveAgentDraft.mockImplementation(async (_id, updates) => {
    Object.assign(ctx.agent, updates);
  });
  const before = initLocalParams(ctx.agent.parameters);
  await useChatParameterActions().editParameters(
    "agent-a",
    parameterEdit(before, { ...before, reasoningEffort: "low" }),
    { sessionId: "session", clearSessionThinking: true }
  );
  expect(ctx.updateSession).toHaveBeenCalledWith("session", {
    parameterOverrides: {
      temperature: 0.4,
      enabledParameters: ["temperature", "reasoningEffort"],
    },
  });
  ctx.detail.parameterOverrides = {
    reasoningEffort: "high",
    enabledParameters: ["temperature", "reasoningEffort"],
  };
  const current = initLocalParams(ctx.agent.parameters);
  await useChatParameterActions().editParameters(
    "agent-a",
    parameterEdit(current, {
      ...current,
      reasoningEffort: undefined,
      enabledParameters: [],
    }),
    { sessionId: "session", clearSessionThinking: true }
  );
  expect(ctx.updateSession).toHaveBeenLastCalledWith("session", {
    parameterOverrides: { enabledParameters: ["temperature"] },
  });
});
it("sends session cleanup through the main window and accepts the updated overrides in the detached projection", async () => {
  ctx.type = "detached-component";
  ctx.detail.parameterOverrides = { reasoningEffort: "high" };
  ctx.requestAction.mockResolvedValue({
    result: undefined,
    sessionParameters: { enabledParameters: ["reasoningEffort"] },
  });
  const edit = parameterEdit({}, { reasoningEffort: "low" });
  await useChatParameterActions().editParameters("agent-a", edit, {
    sessionId: "session",
    clearSessionThinking: true,
  });
  expect(ctx.requestAction).toHaveBeenCalledWith("llm-chat:parameters", {
    kind: "edit-parameters",
    agentId: "agent-a",
    edit,
    sessionId: "session",
    clearSessionThinking: true,
  });
  expect(ctx.detail.parameterOverrides).toEqual({
    enabledParameters: ["reasoningEffort"],
  });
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
  const second = actions.editParameters(
    "agent-a",
    parameterEdit({}, { temperature: 0.2 })
  );
  await flushPromises();
  expect(accepted).toBe(false);
  expect(ctx.saveAgentDraft).toHaveBeenCalledTimes(1);
  finish();
  await Promise.all([first, second]);
  expect(ctx.saveAgentDraft.mock.calls[1]).toEqual([
    "agent-a",
    {
      parameters: expect.objectContaining({ temperature: 0.2 }),
    },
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

it("保留两个窗口分别启用的参数，同一参数值冲突时拒绝旧草稿", async () => {
  const base = initLocalParams({
    temperature: 0.5,
    enabledParameters: ["temperature"],
  });
  ctx.agent.parameters = {
    ...base,
    temperature: 0.8,
    frequencyPenalty: 1,
    enabledParameters: ["temperature", "frequencyPenalty"],
  };
  const actions = useChatParameterActions();
  ctx.saveAgentDraft.mockResolvedValueOnce(undefined);
  await actions.editParameters(
    "agent-a",
    parameterEdit(base, {
      ...base,
      presencePenalty: 0,
      enabledParameters: ["temperature", "presencePenalty"],
    })
  );
  expect(ctx.saveAgentDraft.mock.calls[0][1].parameters).toMatchObject({
    temperature: 0.8,
    frequencyPenalty: 1,
    presencePenalty: 0,
    enabledParameters: ["temperature", "frequencyPenalty", "presencePenalty"],
  });
  await expect(
    actions.editParameters(
      "agent-a",
      parameterEdit(base, { ...base, temperature: 0.7 })
    )
  ).rejects.toThrow("其他窗口");
  expect(ctx.saveAgentDraft).toHaveBeenCalledTimes(1);
});

it("switches the active appearance against the latest draft without replacing its edits", async () => {
  const book = {
    activeId: "day",
    commonCss: ".new{}",
    profiles: [{ id: "day" }, { id: "night" }],
  };
  ctx.agent.chatAppearance = book;
  await useChatParameterActions().selectAppearance("agent-a", "night");
  expect(ctx.saveAgentDraft).toHaveBeenCalledWith("agent-a", {
    chatAppearance: { ...book, activeId: "night" },
  });
  await expect(
    useChatParameterActions().selectAppearance("agent-a", "deleted")
  ).rejects.toThrow();
  expect(ctx.saveAgentDraft).toHaveBeenCalledTimes(1);
});
