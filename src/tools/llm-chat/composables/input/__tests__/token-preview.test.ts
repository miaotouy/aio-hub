// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, effectScope, nextTick } from "vue";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import type { Asset } from "@/types/asset-management";
import { useChatInputTokenPreview } from "../useChatInputTokenPreview";
const state = vi.hoisted(() => ({
  measure: vi.fn(),
  cancel: vi.fn(),
  error: vi.fn(),
  ui: { currentAgentId: { value: "agent" } },
  chat: {
    currentSessionId: "session",
    newSessionDraft: undefined as { index: { id: string } } | undefined,
    currentSession: { displayAgentId: "agent" },
    currentSessionDetail: {
      activeLeafId: "user",
      nodes: { user: { role: "user", parentId: null } },
    },
  },
  agent: { modelId: "model", parameters: {} },
  profiles: { value: [{ id: "profile", models: [{ id: "model" }] }] },
  settings: {
    value: { requestSettings: { longImageSlicing: { enabled: false } } },
  },
  tasks: { value: [] },
}));
vi.mock("@/services/backend-chat-token-client", () => ({
  backendChatTokenClient: { measureInput: state.measure, cancel: state.cancel },
}));
vi.mock("@/tools/llm-chat/composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => state.ui,
}));
vi.mock("../../../stores/llmChatStore", () => ({
  useLlmChatStore: () => state.chat,
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ getAgentById: () => state.agent }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ profiles: state.profiles }),
}));
vi.mock("../../features/useTranscriptionManager", () => ({
  useTranscriptionManager: () => ({ tasks: state.tasks }),
}));
vi.mock("../../settings/useChatSettings", () => ({
  useChatSettings: () => ({ settings: state.settings }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: state.error }),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ debug: vi.fn(), warn: vi.fn() }),
}));
let scope: ReturnType<typeof effectScope>;
beforeEach(() => {
  vi.useFakeTimers();
  state.cancel.mockResolvedValue(false);
});
afterEach(() => {
  scope?.stop();
  vi.useRealTimers();
  vi.resetAllMocks();
  state.chat.newSessionDraft = undefined;
});
function view() {
  const inputText = ref("{{char}}"),
    attachments = ref<Asset[]>([]);
  const options = {
    inputText,
    attachments,
    temporaryModel: ref(null),
    debounceMs: 10,
  };
  scope = effectScope();
  const owner = scope.run(() => useChatInputTokenPreview(options))!;
  return { ...owner, inputText, attachments };
}
it("submits raw drafts and asset identities for backend measurement, projecting only the returned count", async () => {
  state.measure.mockResolvedValue({ count: 123, isEstimated: true });
  const owner = view();
  owner.attachments.value = [
    {
      id: "asset",
      path: "assets/picture.png",
      metadata: { width: 800, height: 1600 },
    } as Asset,
  ];
  await nextTick();
  await owner.calculateTokens();
  expect(state.measure).toHaveBeenCalledWith({
    requestId: expect.any(String),
    text: "{{char}}",
    modelId: "model",
    profileId: "profile",
    sessionId: "session",
    agent: { id: "agent" },
    assetIds: ["asset"],
    virtualAttachments: undefined,
  });
  expect(owner.tokenCount.value).toBe(123);
  expect(owner.tokenEstimated.value).toBe(true);
  expect(owner.isCalculatingTokens.value).toBe(false);
});
it("cancels immediately on draft change and ignores old results throughout the debounce interval", async () => {
  let release!: (value: { count: number; isEstimated: boolean }) => void;
  state.measure
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    )
    .mockResolvedValueOnce({ count: 2, isEstimated: false });
  const owner = view(),
    pending = owner.calculateTokens();
  const previous = state.measure.mock.calls[0][0].requestId;
  owner.inputText.value = "new draft";
  await nextTick();
  expect(state.cancel).toHaveBeenCalledWith(previous);
  release({ count: 999, isEstimated: true });
  await pending;
  expect(owner.tokenCount.value).toBe(0);
  await vi.advanceTimersByTimeAsync(10);
  expect(owner.tokenCount.value).toBe(2);
  owner.inputText.value = "";
  await nextTick();
  await vi.advanceTimersByTimeAsync(10);
  expect(owner.tokenCount.value).toBe(0);
  expect(owner.tokenEstimated.value).toBe(false);
});
it("cancels active work and suppresses late failures after scope disposal", async () => {
  let reject!: (error: Error) => void;
  state.measure.mockImplementation(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      })
  );
  const owner = view(),
    pending = owner.calculateTokens();
  const requestId = state.measure.mock.calls[0][0].requestId;
  scope.stop();
  expect(state.cancel).toHaveBeenCalledWith(requestId);
  reject(Error("late backend failure"));
  await pending;
  expect(state.error).not.toHaveBeenCalled();
  expect(owner.isCalculatingTokens.value).toBe(false);
});

it("measures an unsaved conversation draft without submitting its temporary session identity", async () => {
  state.chat.newSessionDraft = { index: { id: "session" } };
  state.measure.mockResolvedValue({ count: 7, isEstimated: false });
  const owner = view();
  await owner.calculateTokens();
  expect(state.measure).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: undefined,
      agent: { id: "agent" },
      text: "{{char}}",
    })
  );
  expect(owner.tokenCount.value).toBe(7);
});

it.each(["pending", "importing", "error"] as const)(
  "waits for a %s attachment to become available before measuring the full draft",
  async (importStatus) => {
    state.measure.mockResolvedValue({ count: 42, isEstimated: false });
    const owner = view();
    await owner.calculateTokens();
    state.measure.mockClear();

    owner.attachments.value.push({ id: "temporary", importStatus } as Asset);
    await nextTick();
    await vi.advanceTimersByTimeAsync(10);
    await owner.calculateTokens();
    expect(state.measure).not.toHaveBeenCalled();
    expect(owner.tokenCount.value).toBe(0);

    // Clipboard imports update the same reactive object when storage is ready.
    Object.assign(owner.attachments.value[0], {
      id: "stored",
      importStatus: "complete",
    });
    await nextTick();
    await vi.advanceTimersByTimeAsync(10);
    expect(state.measure).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ assetIds: ["stored"] })
    );
    expect(owner.tokenCount.value).toBe(42);
  }
);

it("recalculates when path imports replace an attachment and when it is removed in place", async () => {
  state.measure.mockResolvedValue({ count: 20, isEstimated: false });
  const owner = view();
  owner.attachments.value.push({
    id: "temporary",
    importStatus: "importing",
  } as Asset);
  await nextTick();
  await vi.advanceTimersByTimeAsync(10);
  owner.attachments.value.splice(0, 1, {
    id: "stored",
    importStatus: "complete",
  } as Asset);
  await nextTick();
  await vi.advanceTimersByTimeAsync(10);
  expect(state.measure).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ assetIds: ["stored"] })
  );
  owner.attachments.value.splice(0, 1);
  await nextTick();
  await vi.advanceTimersByTimeAsync(10);
  expect(state.measure).toHaveBeenLastCalledWith(
    expect.objectContaining({ assetIds: [] })
  );
  expect(state.measure).toHaveBeenCalledTimes(2);
});
