// Copyright 2026 miaotouy(Github@miaotouy)
import { mount } from "@vue/test-utils";
import { defineComponent, nextTick, reactive } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { textMessageParts } from "@/shared/chat/content";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "@/shared/chat/session";

const mocks = vi.hoisted(() => ({
  store: {
    editMessage: vi.fn(),
    createBranchFromEdit: vi.fn(),
    regenerateFromNode: vi.fn(),
    continueGeneration: vi.fn(),
    createBranch: vi.fn(),
    toggleNodeEnabled: vi.fn(),
    deleteMessage: vi.fn(),
    updateNodeData: vi.fn(),
    updateMessageTranslation: vi.fn(),
    abortNodeGeneration: vi.fn(),
    reparseNodeToolsInSession: vi.fn(),
    contextAnalyzerNodeId: "",
    contextAnalyzerVisible: false,
  },
  manualCompress: vi.fn(),
  getDraftSnapshot: vi.fn(),
}));
vi.mock("../../../../stores/llmChatStore", () => ({
  useLlmChatStore: () => mocks.store,
}));
vi.mock("../../../../composables/input/useChatInputManager", () => ({
  useChatInputManager: () => ({ getDraftSnapshot: mocks.getDraftSnapshot }),
}));
vi.mock("../../../../composables/features/useContextCompressor", () => ({
  useContextCompressor: () => ({ manualCompress: mocks.manualCompress }),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ getAgentById: () => null }),
}));
vi.mock("@/tools/llm-chat/composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: { value: null } }),
}));
vi.mock("@/composables/useDialogZIndex", () => ({
  useOverlayZIndex: () => ({ zIndex: 2000 }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), error: vi.fn() },
}));
vi.mock(
  "@/tools/agent-manager/components/editors/PresetCompositionSourceEditor.vue",
  () => ({ default: {} })
);
vi.mock("../../../message/CompressionMessage.vue", () => ({ default: {} }));
vi.mock("../../../message/ChatMessage.vue", () => ({
  default: defineComponent({
    name: "ChatMessage",
    props: ["onEdit", "onSaveToBranch"],
    emits: [
      "regenerate",
      "continue",
      "create-branch",
      "toggle-enabled",
      "delete",
      "abort",
      "analyze-context",
      "reparse-tools",
      "compress-to-here",
      "update-translation",
      "screenshot",
    ],
    template: "<div />",
  }),
}));

const GraphNodeDetailPopup = (await import("./GraphNodeDetailPopup.vue"))
  .default;
const wrappers: Array<ReturnType<typeof mount>> = [];
afterEach(() => wrappers.splice(0).forEach((wrapper) => wrapper.unmount()));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.store.contextAnalyzerNodeId = "";
  mocks.store.contextAnalyzerVisible = false;
  mocks.manualCompress.mockResolvedValue({});
  mocks.getDraftSnapshot.mockReturnValue({
    temporaryModel: { modelId: "draft-model", profileId: "draft-profile" },
  });
});
function render(readonly = false) {
  const message = reactive({
    id: "reply",
    parentId: null,
    childrenIds: [],
    role: "assistant",
    status: "complete",
    content: textMessageParts("answer"),
  }) as ChatMessageNode;
  const sessionDetail = {
    id: "viewed-session",
    nodes: { reply: message },
  } as unknown as ChatSessionDetail;
  const sessionIndex = { id: "viewed-session" } as ChatSessionIndex;
  const wrapper = mount(GraphNodeDetailPopup, {
    props: { message, sessionIndex, sessionDetail, visible: true, readonly },
    global: { stubs: { ElButton: true } },
  });
  wrappers.push(wrapper);
  return {
    wrapper,
    child: wrapper.findComponent({ name: "ChatMessage" }),
    sessionDetail,
    sessionIndex,
  };
}

// 保护详情中可见操作实际到达后台，以及模型选项与所读会话的归属。
describe("graph detail actions", () => {
  it("preserves selected models and scopes generation, editing and translation to the viewed session", async () => {
    const { child, wrapper } = render();
    const model = { modelId: "selected-model", profileId: "selected-profile" };
    const translation = {
      content: "译文",
      targetLang: "Chinese",
      timestamp: 1,
    };
    child.vm.$emit("regenerate", model);
    child.vm.$emit("continue", model);
    const operation = {};
    const editReply = Promise.resolve();
    const conflict = new Error("Session revision conflict");
    mocks.store.editMessage.mockReturnValueOnce(editReply);
    mocks.store.createBranchFromEdit.mockRejectedValueOnce(conflict);
    expect(
      child.props("onEdit")("edited", [], [], undefined, operation)
    ).toBe(editReply);
    await expect(
      child.props("onSaveToBranch")("alternative", [], [], undefined, operation)
    ).rejects.toBe(conflict);
    child.vm.$emit("create-branch");
    child.vm.$emit("toggle-enabled");
    child.vm.$emit("update-translation", translation);
    child.vm.$emit("abort");
    child.vm.$emit("screenshot");
    child.vm.$emit("delete");
    await nextTick();
    expect(mocks.store.regenerateFromNode).toHaveBeenCalledExactlyOnceWith(
      "reply",
      { ...model, sessionId: "viewed-session" }
    );
    expect(mocks.store.continueGeneration).toHaveBeenCalledExactlyOnceWith(
      "reply",
      { ...model, sessionId: "viewed-session" }
    );
    expect(mocks.store.editMessage).toHaveBeenCalledExactlyOnceWith(
      "reply",
      "edited",
      [],
      "viewed-session",
      [],
      undefined,
      operation
    );
    expect(mocks.store.createBranchFromEdit).toHaveBeenCalledExactlyOnceWith(
      "reply",
      "alternative",
      [],
      "viewed-session",
      { virtualAttachments: [] },
      undefined,
      operation
    );
    expect(mocks.store.createBranch).toHaveBeenCalledExactlyOnceWith(
      "reply",
      "viewed-session"
    );
    expect(mocks.store.toggleNodeEnabled).toHaveBeenCalledExactlyOnceWith(
      "reply",
      "viewed-session"
    );
    expect(
      mocks.store.updateMessageTranslation
    ).toHaveBeenCalledExactlyOnceWith("reply", translation, "viewed-session");
    expect(mocks.store.abortNodeGeneration).toHaveBeenCalledExactlyOnceWith(
      "reply"
    );
    expect(mocks.store.deleteMessage).toHaveBeenCalledExactlyOnceWith(
      "reply",
      "viewed-session"
    );
    expect(wrapper.emitted("screenshot")).toEqual([["reply"]]);
  });

  it("connects context analysis, tool reparse and compression with their model and session inputs", async () => {
    const { child, sessionIndex, sessionDetail } = render();
    const model = { modelId: "selected-model", profileId: "selected-profile" };
    child.vm.$emit("analyze-context");
    child.vm.$emit("reparse-tools", model);
    child.vm.$emit("compress-to-here");
    await nextTick();
    expect(mocks.store.contextAnalyzerNodeId).toBe("reply");
    expect(mocks.store.contextAnalyzerVisible).toBe(true);
    expect(
      mocks.store.reparseNodeToolsInSession
    ).toHaveBeenCalledExactlyOnceWith("reply", "viewed-session", {
      temporaryModel: model,
    });
    expect(mocks.getDraftSnapshot).toHaveBeenCalledWith("viewed-session");
    expect(mocks.manualCompress).toHaveBeenCalledExactlyOnceWith(
      sessionIndex,
      sessionDetail,
      "reply",
      { modelId: "draft-model", profileId: "draft-profile" }
    );
  });

  it("keeps a readonly child session from issuing write commands through detail events", async () => {
    const { child } = render(true);
    for (const event of [
      "regenerate",
      "continue",
      "create-branch",
      "toggle-enabled",
      "delete",
      "abort",
      "reparse-tools",
      "compress-to-here",
      "update-translation",
    ])
      child.vm.$emit(event);
    child.props("onEdit")("ignored");
    child.props("onSaveToBranch")("ignored");
    await nextTick();
    for (const command of Object.values(mocks.store)) {
      if (typeof command === "function") expect(command).not.toHaveBeenCalled();
    }
    expect(mocks.manualCompress).not.toHaveBeenCalled();
  });
});
