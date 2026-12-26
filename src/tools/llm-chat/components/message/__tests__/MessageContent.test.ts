// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { h, nextTick, reactive, ref, type VNode } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import type { Asset } from "@/types/asset-management";
import { getMessageText, textMessageParts } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import {
  disposeStreamingMessageSource,
  setStreamingActiveParts,
  setStreamingArtifact,
} from "../../../composables/chat/useStreamingMessageSources";
import MessageContent from "../MessageContent.vue";
import ChatMessage from "../ChatMessage.vue";
import type { MessageEditHandler } from "../../../utils/messageEditAttempt";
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
  useLlmChatStore: () => ({ isNodeGenerating: (id: string) => id === "works" }),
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
vi.mock("../../../composables/chat/useTranslation", () => ({
  useTranslation: () => ({}),
}));
vi.mock("@/composables/useImageViewer", () => ({
  useImageViewer: () => ({ state: ref({ visible: false }) }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({}),
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: { getAssetBasePath: async () => "/library" },
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { warning: vi.fn(), success: vi.fn() },
}));
vi.mock("../../../macro-engine", () => ({ MacroProcessor: class {} }));
vi.mock("../../../utils/chatRegexUtils", () => ({
  applyRegexRulesToMessageParts: (parts: ChatMessageNode["content"]) => parts,
  resolveRawRules: () => [],
  filterRulesByRole: () => [],
  filterRulesByDepth: () => [],
}));
vi.mock("../MessageStatistics.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("../MessageHeader.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../MessageMenubar.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../NativeRecordCards.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("../MessageKnowledgeReference.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("@/tools/rich-text-renderer/RichTextRenderer.vue", () => ({
  default: {
    inheritAttrs: false,
    name: "TestProse",
    props: ["content", "streamSource", "renderFilePlaceholder"],
    render(this: {
      content: string;
      renderFilePlaceholder?: (assetId: string) => VNode | null;
      $slots: { "after-content"?: () => VNode[] };
    }) {
      const content = this.content ?? "";
      const parts: (string | VNode)[] = [];
      let offset = 0;
      for (const match of content.matchAll(/【file::([^】]+)】/g)) {
        parts.push(content.slice(offset, match.index), this.renderFilePlaceholder?.(match[1]) ?? match[0]);
        offset = match.index + match[0].length;
      }
      return h("div", { class: "test-prose" }, [
        ...parts, content.slice(offset), ...(this.$slots["after-content"]?.() ?? []),
      ]);
    },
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
    props: ["value", "disabled"],
    emits: ["submit", "update:value", "keydown"],
    methods: {
      focus() {},
      setSelectionRange() {},
      getValue(this: { $el: HTMLTextAreaElement }) {
        return this.$el.value;
      },
    },
    template:
      '<textarea :value="value" :disabled="disabled" @keydown="$emit(\'keydown\', $event)" @keydown.ctrl.enter="$emit(\'submit\')" @input="$emit(\'update:value\', $event.target.value)" />',
  },
}));

let wrapper: ReturnType<typeof mount> | undefined;
afterEach(() => {
  wrapper?.unmount();
  vi.clearAllMocks();
});

async function editMessage(
  virtualAttachments?: ChatMessageNode["virtualAttachments"]
) {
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
        virtualAttachments,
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

it("shows a repeated image inline and keeps every other attachment card", async () => {
  fileInteraction.state = {
    isDraggingOver: ref(false),
    isPasting: ref(false),
    isProcessing: ref(false),
  };
  const picture: Asset = {
    id: "picture",
    type: "image",
    name: "偷看",
    mimeType: "image/png",
    path: "https://example.test/picture.png",
    size: 10,
    sourceModule: "llm-chat",
    createdAt: "2026-01-01T00:00:00.000Z",
    origins: [],
  };
  const other = { ...picture, id: "another-picture" };
  wrapper = mount(MessageContent, {
    props: {
      message: {
        id: "inline-images",
        parentId: "parent",
        childrenIds: [],
        role: "user",
        status: "complete",
        content: textMessageParts("甲【file::picture】，乙【file::picture】。"),
        attachments: [picture, other],
      },
      sessionIndex: null,
      sessionDetail: null,
    },
    global: { plugins: [ElementPlus] },
  });
  const inline = wrapper.findAll(".message-inline-image img");
  expect(inline).toHaveLength(2);
  for (const image of inline) await image.trigger("load");
  const cards = wrapper.findAllComponents(AttachmentCard);
  expect(cards.map((card) => card.props("asset").id)).toEqual([other.id]);
});

it("edits a call without inserting an empty body or coercing typed arguments", async () => {
  fileInteraction.state = {
    isDraggingOver: ref(false),
    isPasting: ref(false),
    isProcessing: ref(false),
  };
  const args = { script: "line A\nnext", nested: { enabled: false }, list: [3, "3"] };
  wrapper = mount(MessageContent, {
    props: {
      message: {
        id: "native-fixture", parentId: "user", childrenIds: [],
        role: "assistant", status: "complete", content: [],
        metadata: { toolCallFormat: "native", toolCallsRequested: [{
          requestId: "call-one", toolName: "Synthetic script", status: "completed",
          nativeArguments: JSON.stringify(args), args: {},
        }] },
      },
      sessionIndex: null,
      sessionDetail: null,
      isEditing: true,
    },
    global: { plugins: [ElementPlus] },
  });
  const field = wrapper.get(".native-argument-editor textarea");
  expect((field.element as HTMLTextAreaElement).value).toBe(args.script);
  await field.setValue("line B\nnext");
  await field.trigger("keydown", { key: "Enter", ctrlKey: true });
  const [content, , , edits] = wrapper.emitted("save-edit")![0] as [
    unknown, unknown, unknown, { requestId: string; arguments: string }[],
  ];
  expect(content).toEqual([]);
  expect(edits[0].requestId).toBe("call-one");
  expect(JSON.parse(edits[0].arguments)).toEqual({ ...args, script: "line B\nnext" });
  await field.trigger("keydown", { key: "Escape" });
  expect(wrapper.emitted("cancel-edit")).toHaveLength(1);
  expect(wrapper.emitted("save-edit")).toHaveLength(1);
});

it("keeps unmatched native notes and edited requests visible alongside a partial receipt", async () => {
  fileInteraction.state = {
    isDraggingOver: ref(false),
    isPasting: ref(false),
    isProcessing: ref(false),
  };
  const note = (id: string, content: string) => ({
    requestId: id, toolId: "vcp:DailyNote", toolName: "日记", methodName: "create",
    nativeArguments: JSON.stringify({ Content: content }),
    args: { Content: content }, status: "completed" as const,
  });
  const completed = note("one", "配对日记");
  const edited = note("two", "编辑后的日记");
  const previous = note("two", "历史日记");
  const pending = note("three", "尚无回执的日记");
  wrapper = mount(MessageContent, {
    props: {
      message: {
        id: "assistant", parentId: "user", childrenIds: ["receipt"],
        role: "assistant", status: "complete", content: textMessageParts("保留的助手正文"),
        metadata: { toolCallFormat: "native", toolCallsRequested: [completed, edited, pending] },
      },
      pairedToolResult: {
        id: "receipt", parentId: "assistant", childrenIds: [],
        role: "tool", status: "complete", content: textMessageParts("合成回执"),
        metadata: { toolCallFormat: "native", toolCalls: [completed, previous].map((call) => ({
          ...call, rawArgs: call.args, status: "success" as const,
        })) },
      },
      sessionIndex: null,
      sessionDetail: null,
    },
    global: { plugins: [ElementPlus] },
  });
  const previews = wrapper.findAll("details");
  for (const preview of previews) {
    if (!preview.element.open) await preview.get("summary").trigger("click");
  }
  const visibleRequests = previews
    .filter((preview) => preview.element.open)
    .map((preview) => JSON.parse(preview.get("pre").text()).Content);
  expect(visibleRequests).toEqual(["编辑后的日记", "尚无回执的日记"]);
  expect(wrapper.text()).toContain("保留的助手正文");
});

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

it("stages pasted text removal until save and restores it after cancelling", async () => {
  const item = {
    id: "paste",
    kind: "text" as const,
    title: "note",
    text: "draft material",
  };
  const items = [item];
  const view = await editMessage(items);
  await view.get(".text-remove").trigger("click");
  expect(view.find(".text-remove").exists()).toBe(false);
  expect(items).toEqual([item]);
  await view.setProps({ isEditing: false });
  await view.setProps({ isEditing: true });
  await view.get(".text-remove").trigger("click");
  await view
    .get("textarea")
    .trigger("keydown", { key: "Enter", ctrlKey: true });
  expect(view.emitted("save-edit")![0][2]).toEqual([]);
});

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

it.each(["edit", "branch"] as const)(
  "keeps the %s draft through a pending save and a conflict, then closes on acceptance",
  async (mode) => {
    fileInteraction.state = {
      isDraggingOver: ref(false),
      isPasting: ref(false),
      isProcessing: ref(false),
    };
    const message: ChatMessageNode = {
      id: "edited-message",
      parentId: "parent",
      childrenIds: [],
      role: "user",
      status: "complete",
      content: textMessageParts("original"),
    };
    let fail!: (error: Error) => void;
    let accept!: () => void;
    const save = vi
      .fn<MessageEditHandler>()
      .mockReturnValueOnce(
        new Promise<void>((_, reject) => {
          fail = reject;
        })
      )
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          accept = resolve;
        })
      );
    const view = mount(ChatMessage, {
      props: {
        message,
        sessionIndex: null,
        sessionDetail: null,
        siblings: [message],
        currentSiblingIndex: 0,
        onEdit: mode === "edit" ? save : undefined,
        onSaveToBranch: mode === "branch" ? save : undefined,
      },
      global: { plugins: [ElementPlus] },
    });
    wrapper = view;
    view.vm.startEdit();
    await nextTick();
    view.get("textarea").element.value = "unsaved draft";
    const buttonIndex = mode === "edit" ? 0 : 1;
    const submit = () =>
      view.findAll(".edit-buttons button")[buttonIndex].trigger("click");
    await submit();
    expect(view.get("textarea").element.value).toBe("unsaved draft");
    expect(getMessageText({ content: save.mock.calls[0][0] })).toBe(
      "unsaved draft"
    );
    expect(view.get("textarea").element.disabled).toBe(true);
    expect(
      view.findAll<HTMLButtonElement>(".edit-buttons button")[2].element.disabled
    ).toBe(true);
    const editor = view.getComponent(ChatTextareaEditor);
    editor.vm.$emit("keydown", new KeyboardEvent("keydown", { key: "Escape" }));
    editor.vm.$emit("submit");
    editor.vm.$emit("update:value", "late input");
    expect(save).toHaveBeenCalledOnce();
    fail(
      Object.assign(new Error("Revision conflict"), {
        code: "SESSION_REVISION_CONFLICT",
      })
    );
    await flushPromises();
    expect(view.get("textarea").element.value).toBe("unsaved draft");
    expect(view.get("textarea").element.disabled).toBe(false);
    const retryDraft = mode === "edit" ? "amended draft" : "unsaved draft";
    await view.get("textarea").setValue(retryDraft);
    await submit();
    expect(getMessageText({ content: save.mock.calls[1][0] })).toBe(retryDraft);
    expect(save.mock.calls[1][4] === save.mock.calls[0][4]).toBe(
      mode === "branch"
    );
    expect(view.get("textarea").element.value).toBe(retryDraft);
    accept();
    await flushPromises();
    expect(view.find("textarea").exists()).toBe(false);
  }
);

it("binds only complete assistant markers to saved works and keeps surrounding prose in order", async () => {
  fileInteraction.state = {
    isDraggingOver: ref(false),
    isPasting: ref(false),
    isProcessing: ref(false),
  };
  const marker = "【embed::workspace:map.md】";
  const message: ChatMessageNode = {
    id: "works",
    parentId: null,
    childrenIds: [],
    role: "assistant",
    status: "generating",
    content: [
      { id: "a", type: "text", text: `before\n${marker.slice(0, -1)}` },
    ],
  };
  const view = mount(MessageContent, {
    props: { message, sessionIndex: null, sessionDetail: null },
    global: { plugins: [ElementPlus] },
  });
  wrapper = view;
  try {
    expect(view.findAll(".streaming-indicator .dot")).toHaveLength(3);
    await view.setProps({ hideStreamingIndicator: true });
    expect(view.find(".streaming-indicator").exists()).toBe(false);
    expect(view.findAll(".chat-artifact, .embed-status")).toHaveLength(0);
    const parts = [
      ...message.content,
      {
        id: "b",
        type: "text" as const,
        text: `】\nmiddle\n${marker}\nafter\n【embed::workspace:missing.md】`,
      },
    ];
    await view.setProps({ message: { ...message, content: parts } });
    setStreamingArtifact(message.id, {
      path: "map.md",
      mode: "message",
      source: "live",
    });
    await nextTick();
    expect(view.findAll(".test-prose").map((part) => part.text())).toEqual([
      "before",
      "live",
      "middle",
      "live",
      "after",
    ]);
    expect(view.findAll(".embed-status")).toHaveLength(1);
    const withTail = (text: string) => ({
      ...message,
      content: [
        ...parts,
        { id: "c", type: "text" as const, text: `\n${text}` },
      ],
    });
    setStreamingActiveParts(message.id, ["c"]);
    await view.setProps({ message: withTail("tail") });
    const tail = view.findAllComponents({ name: "TestProse" }).slice(-1)[0];
    const source = tail.props("streamSource");
    const chunks: string[] = [];
    source.subscribe((chunk: string) => chunks.push(chunk));
    await view.setProps({ message: withTail("tail grows") });
    expect(chunks).toEqual(["\ntail", " grows"]);
    expect(tail.props("streamSource")).toBe(source);
    await view.setProps({ message: withTail("replaced") });
    expect(
      view
        .findAllComponents({ name: "TestProse" })
        .slice(-1)[0]
        .props("streamSource")
    ).not.toBe(source);
    const delivered: ChatMessageNode = {
      ...message,
      status: "complete",
      content: parts,
      metadata: {
        previewArtifacts: [
          { path: "map.md", mode: "message", source: "old" },
          { path: "map.md", mode: "message", source: `saved\n${marker}` },
        ],
        previewAssets: [{ ...pendingAsset(), path: "image.png" }],
      },
    };
    await view.setProps({ message: delivered });
    expect(view.findAll(".test-prose").map((part) => part.text())).toEqual([
      "before",
      `saved\n${marker}`,
      "middle",
      `saved\n${marker}`,
      "after",
    ]);
    expect(view.findAll(".embed-status")).toHaveLength(1);
    expect(view.findAllComponents(AttachmentCard)).toHaveLength(0);
    await view.setProps({ message: { ...delivered, role: "user" } });
    expect(view.get(".test-prose").text()).toContain(marker);
  } finally {
    disposeStreamingMessageSource(message.id);
  }
});
