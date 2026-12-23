import {
  getMessageText,
  textMessageParts,
} from "../../../../shared/chat/content";
import { mount, shallowMount, flushPromises } from "@vue/test-utils";
import { defineComponent, h, nextTick, reactive, watch } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { PresetMessageGroup } from "../../../../shared/agents/types";
import AgentPresetEditor from "./AgentPresetEditor.vue";
import PresetCompositionCard from "./PresetCompositionCard.vue";
import PresetMessageCard from "./PresetMessageCard.vue";
import AgentPresetBatchDialog from "./AgentPresetBatchDialog.vue";
import PresetAttachmentReviewDialog from "./PresetAttachmentReviewDialog.vue";
import { readText, writeText } from "@/platform/native/clipboard";

vi.mock("@/tools/llm-chat/stores/userProfileStore", () => ({
  useUserProfileStore: () => ({ getEffectiveProfile: () => null }),
}));
const anchorState = vi.hoisted(() => ({
  definitions: [] as { id: string; kind?: string }[],
}));
vi.mock("@/tools/llm-chat/composables/ui/useAnchorRegistry", () => ({
  useAnchorRegistry: () => ({
    getSystemAnchors: () => anchorState.definitions,
    hasAnchor: () => false,
  }),
}));
vi.mock("./usePresetTokenCalculator", async () => {
  const { ref } = await import("vue");
  return {
    usePresetTokenCalculator: () => ({
      messageTokens: ref(new Map()),
      totalTokens: ref(0),
      isCalculatingTokens: ref(false),
    }),
  };
});
const confirmOverwrite = vi.hoisted(() => vi.fn().mockResolvedValue("confirm"));
vi.mock("element-plus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("element-plus")>()),
  ElMessageBox: { confirm: confirmOverwrite },
}));
vi.mock("./PresetCompositionCard.vue", () => ({
  default: {
    name: "PresetCompositionCard",
    props: ["message", "saveMessage"],
    template: "<div />",
  },
}));
vi.mock("./PresetMessageCard.vue", () => ({
  default: {
    name: "PresetMessageCard",
    props: ["element", "onRadioChange"],
    template: "<div />",
  },
}));
vi.mock("./PresetCompositionConversion.vue", () => ({ default: {} }));
vi.mock("./PresetGroupPanel.vue", () => ({ default: {} }));
vi.mock("./PresetGroupEditDialog.vue", () => ({ default: {} }));
vi.mock("./STPresetImportDialog.vue", () => ({ default: {} }));
vi.mock("./AgentPresetBatchDialog.vue", () => ({ default: {} }));
vi.mock("../editors/PresetMessageEditor.vue", () => ({
  default: {
    props: ["initialForm", "saveMessage"],
    template: "<div />",
  },
}));
vi.mock(
  "@/tools/user-profile-manager/components/user-profile/EditUserProfileDialog.vue",
  () => ({ default: {} })
);
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
const wrappers: ReturnType<typeof shallowMount>[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
  anchorState.definitions = [];
  vi.clearAllMocks();
});
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const messages = (): ChatMessageNode[] =>
  [
    {
      id: "a",
      role: "system",
      content: textMessageParts(""),
      isEnabled: true,
      groupId: "g",
      presetComposition: {
        version: 1,
        separator: "",
        parts: [
          {
            id: "text",
            kind: "choice",
            selectedOptionId: "text-version",
            options: [{ id: "text-version", content: "before" }],
          },
        ],
      },
    },
    {
      id: "b",
      role: "system",
      content: textMessageParts("other"),
      isEnabled: false,
      groupId: "g",
    },
  ] as ChatMessageNode[];
const mountEditor = (
  modelValue = messages(),
  savePresetMessage?: (
    next: ChatMessageNode,
    previous: ChatMessageNode
  ) => Promise<void>
) => {
  const wrapper = shallowMount(AgentPresetEditor, {
    props: {
      modelValue,
      agent: {
        presetGroups: [
          { id: "g", name: "Choice", selectionMode: "radio", enabled: true },
        ],
      },
      savePresetMessage,
    },
    global: {
      renderStubDefaultSlot: true,
      stubs: {
        ElDropdown: { name: "ElDropdown", template: "<div><slot /></div>" },
      },
    },
  });
  wrappers.push(wrapper);
  return wrapper;
};

// The callback owns persistence and may reconcile newer radio selections while saving.
it("adopts the authoritative selection returned through modelValue during a pending save", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const wrapper = mountEditor(messages(), async (next) => {
    await pending;
    await wrapper.setProps({
      modelValue: [
        { ...next, isEnabled: false },
        { ...messages()[1], isEnabled: true },
      ],
    });
  });
  const card = wrapper.getComponent(PresetCompositionCard);
  const previous = copy(card.props("message"));
  const next = copy(previous);
  next.presetComposition!.parts[0] = {
    id: "text",
    kind: "choice",
    selectedOptionId: "text-version",
    options: [{ id: "text-version", content: "saved" }],
  };
  const saving = card.props("saveMessage")(next, previous);
  const other = wrapper.getComponent(PresetMessageCard);
  other.props("onRadioChange")!(other.props("element"));
  finish();
  await saving;
  await flushPromises();
  expect(
    wrapper.getComponent(PresetCompositionCard).props("message")
  ).toMatchObject({
    isEnabled: false,
    presetComposition: next.presetComposition,
  });
  expect(
    wrapper.getComponent(PresetMessageCard).props("element").isEnabled
  ).toBe(true);
});

it("still emits local composition saves when no persistence callback is provided", async () => {
  const wrapper = mountEditor();
  const card = wrapper.getComponent(PresetCompositionCard);
  const previous = copy(card.props("message"));
  const next = copy(previous);
  next.presetComposition!.separator = "\n";
  await card.props("saveMessage")(next, previous);
  const emitted = wrapper.emitted("update:modelValue")!;
  expect(
    (emitted[emitted.length - 1][0] as ChatMessageNode[])[0].presetComposition
      ?.separator
  ).toBe("\n");
});

async function pasteNewMessage(wrapper: ReturnType<typeof mountEditor>) {
  const dropdown = wrapper
    .findAllComponents({ name: "ElDropdown" })
    .find((item) => item.find('[aria-label="粘贴预设消息"]').exists())!;
  dropdown.vm.$emit("command", "message");
  await flushPromises();
}

it("copies a message across agents before history without replacing the target or inheriting its source group", async () => {
  const source = messages()[1];
  source.name = "Reminder";
  source.content = textMessageParts("  {{CHAR}}\n{{agent}}  ");
  source.injectionStrategy = {
    type: "anchor",
    anchorTarget: "last_user",
    anchorPosition: "before",
  };
  source.modelMatch = { enabled: true, patterns: ["gpt", "deepseek"] };
  source.toolCondition = "available";
  source.presetAttachments = [{ assetId: "picture" }];
  const copySource = mountEditor([source]);
  copySource.getComponent(PresetMessageCard).vm.$emit("copy", source);
  await flushPromises();
  copySource
    .getComponent(PresetAttachmentReviewDialog)
    .vm.$emit("confirm", [-1]);
  await flushPromises();
  vi.mocked(readText).mockResolvedValue(vi.mocked(writeText).mock.lastCall![0]);
  const history = {
    ...messages()[1],
    id: "history",
    type: "chat_history",
    groupId: undefined,
  } as ChatMessageNode;
  const target = mountEditor([...messages(), history]);
  await pasteNewMessage(target);
  expect(target.emitted("update:modelValue")).toBeUndefined();
  target.getComponent(PresetAttachmentReviewDialog).vm.$emit("confirm", [-1]);
  await flushPromises();
  const result = target.emitted(
    "update:modelValue"
  )![0][0] as ChatMessageNode[];
  expect(result.map((m) => m.id)).toEqual([
    "a",
    "b",
    expect.any(String),
    "history",
  ]);
  const pasted = result[2];
  expect(pasted.id).not.toBe(source.id);
  expect(pasted.groupId).toBeUndefined();
  expect(pasted).toMatchObject({
    role: source.role,
    name: source.name,
    content: source.content,
    injectionStrategy: source.injectionStrategy,
    modelMatch: source.modelMatch,
    toolCondition: source.toolCondition,
    presetAttachments: source.presetAttachments,
    isEnabled: true,
    type: "message",
  });
});

it("leaves the target intact when a whole preset is pasted as a single message", async () => {
  vi.mocked(readText).mockResolvedValue(
    JSON.stringify({ messages: messages() })
  );
  const target = mountEditor();
  await pasteNewMessage(target);
  expect(target.emitted("update:modelValue")).toBeUndefined();
});

it("preserves native composition text in single-message clipboard paste", async () => {
  const pasted = {
    ...messages()[0],
    presetComposition: {
      version: 1,
      separator: "",
      parts: [
        {
          id: "raw",
          kind: "choice",
          selectedOptionId: "raw-version",
          options: [
            {
              id: "raw-version",
              content: "<description>Literal</description> {{CHAR}}",
            },
          ],
        },
      ],
    },
  };
  vi.mocked(readText).mockResolvedValue(JSON.stringify(pasted));
  const wrapper = mountEditor();
  wrapper.getComponent(PresetCompositionCard).vm.$emit("paste");
  await flushPromises();
  expect(
    wrapper.getComponent(PresetCompositionCard).props("message")
      .presetComposition
  ).toEqual(pasted.presetComposition);
});

// Protect persisted preset structure when new targeting-only anchors are registered.
it("automatically persists placeholder cards while keeping dynamic targets out of the preset list", () => {
  anchorState.definitions = [
    { id: "chat_history", kind: "placeholder" },
    { id: "last_user", kind: "dynamic_message" },
    { id: "last_assistant", kind: "dynamic_message" },
    { id: "last_message", kind: "dynamic_message" },
    { id: "tool_instructions", kind: "source" },
    { id: "worldbook", kind: "source" },
  ];
  const wrapper = mountEditor([]);
  const emitted = wrapper.emitted("update:modelValue")!;
  expect(
    (emitted[emitted.length - 1][0] as ChatMessageNode[]).map((m) => m.type)
  ).toEqual(["chat_history"]);
});

it("imports messages, groups and source anchors in one draft update and follows undo and redo", async () => {
  anchorState.definitions = [{ id: "chat_history", kind: "placeholder" }];
  const draft = reactive({
    presetMessages: messages(),
    presetGroups: [
      { id: "g", name: "Choice", selectionMode: "radio", enabled: true },
    ] as PresetMessageGroup[],
    presetSources: [] as string[],
  });
  const before = copy(draft);
  const snapshots: (typeof before)[] = [];
  const persist = vi.fn();
  const wrapper = mount(
    defineComponent({
      setup() {
        watch(draft, () => snapshots.push(copy(draft)), { deep: true });
        return () =>
          h(AgentPresetEditor, {
            agent: draft,
            modelValue: draft.presetMessages,
            "onUpdate:modelValue": (value) => {
              draft.presetMessages = value;
            },
            savePresetMessages: persist,
            savePresetMessage: persist,
          });
      },
    }),
    {
      shallow: true,
      global: {
        provide: { "agent-editor-history": {} },
        renderStubDefaultSlot: true,
        stubs: {
          AgentPresetEditor: false,
          ElDropdown: { name: "ElDropdown", template: "<div><slot /></div>" },
        },
      },
    }
  );
  wrappers.push(wrapper);
  await nextTick();
  expect(snapshots).toHaveLength(0);

  const importedGroup = {
    id: "new",
    name: "New group",
    enabled: true,
    selectionMode: "checkbox",
  };
  vi.mocked(readText).mockResolvedValue(
    JSON.stringify({
      messages: [{ role: "system", content: "imported", groupId: "new" }],
      groups: [importedGroup],
      presetSources: ["tool_instructions"],
    })
  );
  wrapper
    .findAllComponents({ name: "ElDropdown" })
    .find((item) => item.find('[aria-label="粘贴预设消息"]').exists())!
    .vm.$emit("command", "preset");
  await flushPromises();
  expect(snapshots).toHaveLength(1);
  const imported = snapshots[0];
  expect(imported.presetGroups).toEqual([importedGroup]);
  expect(imported.presetSources).toEqual(["tool_instructions"]);
  expect(
    imported.presetMessages.some(
      (message) =>
        message.groupId === "new" && getMessageText(message) === "imported"
    )
  ).toBe(true);

  Object.assign(draft, copy(before));
  await nextTick();
  expect(wrapper.getComponent(PresetCompositionCard).props("message").id).toBe(
    "a"
  );
  expect(snapshots).toHaveLength(2);
  Object.assign(draft, copy(imported));
  await nextTick();
  expect(wrapper.findComponent(PresetCompositionCard).exists()).toBe(false);
  expect(snapshots).toHaveLength(3);

  const batch = wrapper.getComponent(AgentPresetBatchDialog);
  const remaining = draft.presetMessages.filter(
    (message) => message.type === "chat_history"
  );
  batch.vm.$emit("save", remaining);
  await nextTick();
  expect(snapshots).toHaveLength(4);
  expect(draft.presetMessages).toEqual(remaining);
  expect(persist).not.toHaveBeenCalled();
});
