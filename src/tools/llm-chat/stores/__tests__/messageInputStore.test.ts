import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { computed, ref } from "vue";
import type { Asset } from "@/types/asset-management";
import type { VirtualTextAttachment } from "../../../../shared/chat/types/virtual-attachment";

const convertPathsMock = vi.hoisted(() => vi.fn());

vi.mock("../../composables/input/useChatInputManager", () => ({
  useChatInputManager: () => {
    const attachments = ref<Asset[]>([]);
    const virtualAttachments = ref<VirtualTextAttachment[]>([]);
    return {
      scanAndFixPlaceholders: vi.fn(),
      convertPathsToAttachments: convertPathsMock,
      inputText: ref(""),
      attachments,
      virtualAttachments,
      activeSessionId: ref("session"),
      isProcessingAttachments: ref(false),
      hasAttachments: computed(
        () => attachments.value.length + virtualAttachments.value.length > 0
      ),
      attachmentCount: computed(() => attachments.value.length),
      temporaryModel: ref(null),
      temporaryThinking: ref(null),
      continuationModel: ref(null),
      knowledgeReference: ref(null),
      draftClipboard: ref(null),
      getDraftSnapshot: () => ({
        virtualAttachments: virtualAttachments.value,
      }),
      addVirtualAttachment: (attachment: VirtualTextAttachment) => {
        virtualAttachments.value = [...virtualAttachments.value, attachment];
      },
      addAssets: (assets: Asset[]) => {
        attachments.value.push(...assets);
      },
    };
  },
}));
vi.mock("../../composables/input/useChatInputTokenPreview", () => ({
  useChatInputTokenPreview: () => ({}),
}));
vi.mock("@/composables/useLlmProfiles", () => ({ useLlmProfiles: () => ({}) }));
vi.mock("../../composables/chat/useTranslation", () => ({
  useTranslation: () => ({}),
}));
vi.mock("../../composables/features/useContextCompressor", () => ({
  useContextCompressor: () => ({}),
}));
vi.mock("../llmChatStore", () => ({
  useLlmChatStore: () => ({
    currentSessionId: "session",
    isSessionCompressing: () => true,
  }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("@/composables/useModelSelectDialog", () => ({
  useModelSelectDialog: () => ({}),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({}),
}));
vi.mock("../../composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({}),
}));
vi.mock("@/composables/useWindowSyncBus", () => ({
  useWindowSyncBus: () => ({}),
}));
vi.mock("../userProfileStore", () => ({ useUserProfileStore: () => ({}) }));
vi.mock("../../macro-engine", () => ({
  MacroProcessor: class {},
  createMacroContext: vi.fn(),
}));
vi.mock("@/composables/useAttachmentProcessor", () => ({
  processInlineData: vi.fn(),
}));
vi.mock("../../composables/features/useTranscriptionManager", () => ({
  useTranscriptionManager: () => ({}),
}));
vi.mock("@/composables/useAssetManager", () => ({ assetManagerEngine: {} }));
vi.mock("@/tools/knowledge-base/services/reference", () => ({
  validateKnowledgeReferenceForAgent: vi.fn(),
}));
vi.mock("@/tools/knowledge-base/services/access", () => ({
  normalizeAgentKnowledgeAccess: vi.fn(),
}));

import { processInlineData } from "@/composables/useAttachmentProcessor";
import { customMessage } from "@/utils/customMessage";
import { useMessageInputStore } from "../messageInputStore";

function pasteEvent(text: string): ClipboardEvent {
  const event = new Event("paste", { cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files: [], getData: () => text },
  });
  return event as ClipboardEvent;
}

describe("message input", () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    vi.clearAllMocks();
    convertPathsMock.mockReset();
  });

  it("bounds failure previews while retaining complete paths and reasons for copying", async () => {
    const failures = Array.from({ length: 5 }, (_, i) => ({
      path: `C:/docs/${i}.md ` + "后续长文".repeat(10000),
      reason: "读取失败\n".repeat(1000),
    }));
    convertPathsMock.mockResolvedValue({
      successCount: 0,
      failedCount: 5,
      totalCount: 5,
      failures,
    });
    await useMessageInputStore().handleConvertPaths();
    const options = vi.mocked(customMessage.warning).mock.calls[0][0] as {
      message: { children: string };
      copyText: string;
    };
    const preview = options.message.children;
    expect(preview.length).toBeLessThan(900);
    const lines = preview.split("\n");
    for (let i = 0; i < 3; i++) {
      expect(lines[1 + i * 2].length).toBeLessThanOrEqual(80);
      expect(lines[2 + i * 2].length).toBeLessThanOrEqual(160);
      expect(lines[2 + i * 2].endsWith("…")).toBe(true);
    }
    for (const { path, reason } of failures) {
      expect(options.copyText).toContain(`${reason}\n${path}`);
    }
  });

  // 压缩期间允许提交消息，等待由聊天请求编排层负责。
  it("dispatches messages while the current session is compressing", async () => {
    const store = useMessageInputStore();
    store.inputText = "message sent during compression";
    const send = vi.fn();
    store.registerSendCallback(send);
    expect(store.isCompressing).toBe(true);
    await store.handleSend();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "message sent during compression",
        sessionId: "session",
      })
    );
    expect(customMessage.warning).not.toHaveBeenCalled();
  });

  it("extracts inline images before long text conversion", async () => {
    const store = useMessageInputStore();
    const imageText = `![image](data:image/png;base64,${"A".repeat(150000)})`;
    const asset = { id: "image", type: "image", name: "image.png" } as Asset;
    const processedText = "![image](appdata://image.png)";
    vi.mocked(processInlineData).mockResolvedValue({
      processedText,
      newAssets: [asset],
    });
    const editor = {
      getSelectionRange: () => ({ start: 2, end: 5 }),
      insertText: vi.fn(),
      focus: vi.fn(),
    };
    store.registerTextareaRef(editor);
    const event = pasteEvent(imageText);
    await store.handlePaste(event);
    expect(event.defaultPrevented).toBe(true);
    expect(store.attachments).toEqual([asset]);
    expect(store.virtualAttachments).toEqual([]);
    expect(editor.insertText).toHaveBeenCalledWith(processedText, 2, 5);
  });

  it.each([false, true])(
    "retains full long text with image extraction enabled=%s",
    async (extractBase64FromPaste) => {
      const store = useMessageInputStore();
      store.settings.extractBase64FromPaste = extractBase64FromPaste;
      const text = extractBase64FromPaste
        ? "普通长文本\r\n".repeat(700)
        : `![image](data:image/png;base64,${"A".repeat(4000)})`;
      const event = pasteEvent(text);
      await store.handlePaste(event);
      expect(event.defaultPrevented).toBe(true);
      expect(store.virtualAttachments).toEqual([
        expect.objectContaining({ text }),
      ]);
      expect(processInlineData).not.toHaveBeenCalled();
    }
  );
});
