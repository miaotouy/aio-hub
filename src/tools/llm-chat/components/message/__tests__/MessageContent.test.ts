// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { nextTick, reactive, ref } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import type { Asset } from "@/types/asset-management";
import { textMessageParts } from "@/shared/chat/content";
import MessageContent from "../MessageContent.vue";
import MessageEditFileArea from "../MessageEditFileArea.vue";
import ChatTextareaEditor from "../../message-input/ChatTextareaEditor.vue";
import AttachmentCard from "../../AttachmentCard.vue";

const fileInteraction = vi.hoisted(() => ({ state: null as any }));
vi.mock("@/composables/useFileInteraction", () => ({
  useChatFileInteraction: () => fileInteraction.state,
}));
vi.mock("../../../composables/settings/useChatSettings", () => ({
  useChatSettings: () => ({
    settings: ref({
      uiPreferences: { useNativeTextarea: true },
      regexConfig: {},
      transcription: { enabled: false },
    }),
  }),
}));
vi.mock("@/tools/llm-chat/composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: ref(null) }),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ getAgentById: () => undefined }),
}));
vi.mock("../../../stores/llmChatStore", () => ({
  useLlmChatStore: () => ({ isNodeGenerating: () => false }),
}));
vi.mock("../../../stores/userProfileStore", () => ({
  useUserProfileStore: () => ({ getEffectiveProfile: () => undefined }),
}));
vi.mock("../../../composables/ui/useModelReselection", () => ({
  useModelReselection: () => ({}),
}));
vi.mock("../../../composables/features/useTranscriptionManager", () => ({
  useTranscriptionManager: () => ({}),
}));
vi.mock("@/composables/useImageViewer", () => ({
  useImageViewer: () => ({ state: ref({ visible: false }) }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({}),
}));
vi.mock("@/composables/useAssetManager", () => ({ assetManagerEngine: {} }));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { warning: vi.fn(), success: vi.fn() },
}));
vi.mock("../../../macro-engine", () => ({ MacroProcessor: class {} }));
vi.mock("../../../utils/chatRegexUtils", () => ({
  resolveRawRules: () => [],
  filterRulesByRole: () => [],
  filterRulesByDepth: () => [],
}));
vi.mock("../MessageStatistics.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("../../VirtualTextAttachments.vue", () => ({ default: {} }));
vi.mock("@/tools/rich-text-renderer/RichTextRenderer.vue", () => ({
  default: {},
}));
vi.mock("@/tools/token-calculator/token-calculator.registry", () => ({
  tokenCalculatorService: {
    calculateTokens: vi.fn(async () => ({ count: 120 })),
  },
}));
vi.mock("@/tools/rich-text-renderer/components/nodes/VcpToolNode.vue", () => ({
  default: {},
}));
vi.mock("@/components/common/DocumentViewer.vue", () => ({ default: {} }));
vi.mock("@/components/common/BaseDialog.vue", () => ({ default: {} }));
vi.mock("../../AttachmentCard.vue", () => ({
  default: { props: ["asset"], emits: ["remove"], template: "<div />" },
}));
vi.mock("../../message-input/ChatCodeMirrorEditor.vue", () => ({
  default: {},
}));
vi.mock("../../message-input/ChatTextareaEditor.vue", () => ({
  default: {
    props: ["value"],
    emits: ["submit", "update:value"],
    methods: { focus() {}, setSelectionRange() {} },
    template:
      '<textarea :value="value" @keydown.ctrl.enter="$emit(\'submit\')" @input="$emit(\'update:value\', $event.target.value)" />',
  },
}));

let wrapper: ReturnType<typeof mount> | undefined;
afterEach(() => {
  wrapper?.unmount();
  vi.clearAllMocks();
});

async function editMessage() {
  fileInteraction.state = {
    isDraggingOver: ref(false),
    isPasting: ref(false),
    isProcessing: ref(false),
  };
  wrapper = mount(MessageContent, {
    props: {
      message: {
        id: "edited-message",
        parentId: "parent",
        childrenIds: [],
        role: "user",
        status: "complete",
        content: textMessageParts("original"),
      },
      sessionIndex: null,
      sessionDetail: null,
      isEditing: true,
    },
    global: { plugins: [ElementPlus] },
  });
  await nextTick();
  await wrapper.get("textarea").setValue("edited draft");
  return wrapper;
}

it.each([
  {
    reasoningStartTime: 1000,
    reasoningEndTime: 6000,
    reasoningDurationMs: 2400,
  },
  { reasoningStartTime: 1000, reasoningEndTime: 3400 },
])(
  "displays recorded reasoning duration when reopening a message: %o",
  async (timing) => {
    fileInteraction.state = {
      isDraggingOver: ref(false),
      isPasting: ref(false),
      isProcessing: ref(false),
    };
    wrapper = mount(MessageContent, {
      props: {
        message: {
          id: "recorded-reasoning",
          parentId: null,
          childrenIds: [],
          role: "assistant",
          status: "complete",
          content: [
            { id: "provider-reasoning-7", type: "reasoning", text: "Thoughts" },
            { id: "provider-text-8", type: "text", text: "Answer" },
          ],
          metadata: {
            modelId: "test-model",
            profileId: "test-profile",
            tokensPerSecond: 300,
            requestStartTime: 500,
            requestEndTime: 10000,
            ...timing,
          },
        },
        sessionIndex: null,
        sessionDetail: null,
      },
      global: { plugins: [ElementPlus] },
    });
    await flushPromises();
    expect(wrapper.get(".thinking-time").text()).toBe("2.4s");
  }
);

function pendingAsset() {
  return reactive<Asset>({
    id: "temporary-id",
    uploadingId: "temporary-id",
    name: "pasted.png",
    path: "blob:pending",
    type: "image",
    mimeType: "image/png",
    size: 10,
    createdAt: "2026-12-05T00:00:00Z",
    sourceModule: "llm-chat",
    origins: [],
    importStatus: "importing",
  });
}

it("blocks saving and branching during paste preparation and upload, then submits the completed asset and current draft", async () => {
  const view = await editMessage();
  const saves = () => view.findAll(".edit-buttons button").slice(0, 2);
  fileInteraction.state.isPasting.value = true;
  await nextTick();
  expect(
    saves().every((button) => button.attributes("disabled") !== undefined)
  ).toBe(true);
  view.getComponent(ChatTextareaEditor).vm.$emit("submit");
  expect(view.emitted("save-edit")).toBeUndefined();

  const asset = pendingAsset();
  view.getComponent(MessageEditFileArea).props("handleAssets")([asset]);
  fileInteraction.state.isPasting.value = false;
  await nextTick();
  await saves()[1].trigger("click");
  await view
    .get("textarea")
    .trigger("keydown", { key: "Enter", ctrlKey: true });
  expect(view.emitted("save-to-branch")).toBeUndefined();
  expect(view.emitted("save-edit")).toBeUndefined();
  expect(view.get("textarea").element.value).toBe("edited draft");

  Object.assign(asset, {
    id: "stored-id",
    path: "images/stored.png",
    importStatus: "complete",
  });
  await nextTick();
  expect(
    saves().every((button) => button.attributes("disabled") === undefined)
  ).toBe(true);
  await saves()[1].trigger("click");
  await view
    .get("textarea")
    .trigger("keydown", { key: "Enter", ctrlKey: true });
  for (const event of ["save-to-branch", "save-edit"]) {
    const [parts, assets] = view.emitted(event)![0] as [
      Array<{ text: string }>,
      Asset[],
    ];
    expect(parts[0].text).toBe("edited draft");
    expect(assets[0]).toMatchObject({
      id: "stored-id",
      path: "images/stored.png",
      importStatus: "complete",
    });
  }
});

it("keeps a failed upload in the editor and allows saving after removing it", async () => {
  const view = await editMessage();
  const asset = pendingAsset();
  view.getComponent(MessageEditFileArea).props("handleAssets")([asset]);
  asset.importStatus = "error";
  await nextTick();
  view.getComponent(ChatTextareaEditor).vm.$emit("submit");
  expect(view.emitted("save-edit")).toBeUndefined();
  expect(
    view.findAll(".edit-buttons button")[1].attributes("disabled")
  ).toBeDefined();
  view.getComponent(AttachmentCard).vm.$emit("remove", asset);
  await nextTick();
  await view
    .get("textarea")
    .trigger("keydown", { key: "Enter", ctrlKey: true });
  expect(view.emitted("save-edit")![0][1]).toEqual([]);
});
