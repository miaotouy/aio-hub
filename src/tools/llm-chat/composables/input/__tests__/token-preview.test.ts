// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, reactive, effectScope, nextTick } from "vue";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import type { Asset } from "@/types/asset-management";
import type { ModelIdentifier } from "@/shared/chat/llm";
import type { LlmModelInfo } from "@/types/llm-profiles";
import { getSerializableBuiltinProfiles } from "@/shared/tokenizers/builtin-tokenizer-index";
import { TokenCalculatorEngine } from "@/shared/tokenizers/token-calculator-engine";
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
      nodes: {} as Record<
        string,
        { role: string; parentId: string | null; metadata?: ModelIdentifier }
      >,
    },
  },
  agent: { modelId: "model", profileId: "profile", parameters: {} },
  profiles: {
    value: [] as {
      id: string;
      models: Pick<LlmModelInfo, "id" | "tokenizerProfileId">[];
    }[],
  },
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
vi.mock("@/tools/token-calculator/stores/tokenizerRegistryStore", () => ({
  useTokenizerRegistryStore: () => ({
    isLoaded: true,
    revision: 1,
    previewResolve(modelId: string, tokenizerProfileId?: string) {
      const match = engine.resolveProfile(
        modelId,
        undefined,
        tokenizerProfileId
      );
      return {
        profile: match && { ...match.profile, confidence: match.confidence },
      };
    },
  }),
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
const engine = new TokenCalculatorEngine();
engine.setRegistry({
  profiles: getSerializableBuiltinProfiles(),
  rules: [{ id: "alias", pattern: "^alias$", profileId: "gpt4" }],
});
beforeEach(() => {
  vi.useFakeTimers();
  state.cancel.mockResolvedValue(false);
  state.agent = reactive({
    modelId: "model",
    profileId: "profile",
    parameters: {},
  });
  state.profiles.value = [{ id: "profile", models: [{ id: "model" }] }];
  state.chat.currentSessionDetail = {
    activeLeafId: "user",
    nodes: { user: { role: "user", parentId: null } },
  };
});
afterEach(() => {
  scope?.stop();
  vi.useRealTimers();
  vi.resetAllMocks();
  state.chat.newSessionDraft = undefined;
});
function view(text = "{{char}}") {
  const inputText = ref(text),
    attachments = ref<Asset[]>([]);
  const options = {
    inputText,
    attachments,
    temporaryModel: ref<ModelIdentifier | null>(null),
    debounceMs: 10,
  };
  scope = effectScope();
  const owner = scope.run(() => useChatInputTokenPreview(options))!;
  return {
    ...owner,
    inputText,
    attachments,
    temporaryModel: options.temporaryModel,
  };
}

it("reuses the plain draft count when two models resolve to the same tokenizer and estimate status", async () => {
  state.profiles.value[0].models.push(
    { id: "alias", tokenizerProfileId: "gemini" },
    { id: "other" },
    { id: "gpt-4o" }
  );
  state.measure
    .mockResolvedValueOnce({ count: 12, isEstimated: true })
    .mockResolvedValueOnce({ count: 12, isEstimated: false });
  const owner = view("draft");
  await vi.advanceTimersByTimeAsync(10);

  for (const modelId of ["alias", "other"]) {
    owner.temporaryModel.value = { profileId: "profile", modelId };
    await nextTick();
    await vi.advanceTimersByTimeAsync(10);
  }
  expect(state.measure).toHaveBeenCalledTimes(1);
  expect(owner.tokenCount.value).toBe(12);
  expect(owner.tokenEstimated.value).toBe(true);

  owner.temporaryModel.value = { profileId: "profile", modelId: "gpt-4o" };
  await nextTick();
  await vi.advanceTimersByTimeAsync(10);
  expect(state.measure).toHaveBeenCalledTimes(2);
  expect(owner.tokenEstimated.value).toBe(false);
});

it("updates the draft count on an agent channel switch with a different tokenizer for the same model ID", async () => {
  state.chat.currentSessionDetail = {
    activeLeafId: "assistant",
    nodes: {
      assistant: {
        role: "assistant",
        parentId: null,
        metadata: { profileId: "profile", modelId: "old-model" },
      },
    },
  };
  state.profiles.value[0].models.push({ id: "old-model" });
  state.profiles.value.push({
    id: "other-profile",
    models: [{ id: "model", tokenizerProfileId: "gemini" }],
  });
  state.measure.mockResolvedValue({ count: 7, isEstimated: true });
  view("draft");
  await vi.advanceTimersByTimeAsync(10);
  expect(state.measure).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ profileId: "profile", modelId: "model" })
  );

  state.agent.profileId = "other-profile";
  await nextTick();
  await vi.advanceTimersByTimeAsync(10);
  expect(state.measure).toHaveBeenCalledTimes(2);
  expect(state.measure).toHaveBeenLastCalledWith(
    expect.objectContaining({ profileId: "other-profile", modelId: "model" })
  );
});

it.each(["macro", "attachment"] as const)(
  "remeasures a draft with a %s when the model changes within the same tokenizer",
  async (kind) => {
    state.profiles.value[0].models.push({ id: "alias" });
    state.measure.mockResolvedValue({ count: 7, isEstimated: true });
    const owner = view(kind === "macro" ? "{{model}}" : "draft");
    if (kind === "attachment")
      owner.attachments.value.push({ id: "image" } as Asset);
    await nextTick();
    await vi.advanceTimersByTimeAsync(10);

    owner.temporaryModel.value = { profileId: "profile", modelId: "alias" };
    await nextTick();
    await vi.advanceTimersByTimeAsync(10);
    expect(state.measure).toHaveBeenCalledTimes(2);
    expect(state.measure).toHaveBeenLastCalledWith(
      expect.objectContaining({ modelId: "alias" })
    );
  }
);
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
