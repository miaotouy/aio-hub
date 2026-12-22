import { shallowMount, flushPromises } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import ElementPlus from "element-plus";
import PresetMessageEditor from "./PresetMessageEditor.vue";
import PresetCompositionEditor from "./PresetCompositionEditor.vue";
import AgentGreetingEditor from "../assets/AgentGreetingEditor.vue";
import type { GreetingMessage } from "../../../../shared/agents/types";
import {
  compilePresetComposition,
  type PresetComposition,
} from "@aiohub/agent-preset-core";

const { askToLeave } = vi.hoisted(() => ({ askToLeave: vi.fn() }));
vi.mock("@/utils/monaco", () => ({}));
vi.mock("@/components/common/RichCodeEditor.vue", () => ({
  default: {
    inheritAttrs: false,
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template:
      '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
}));
vi.mock("@/tools/llm-chat/stores/userProfileStore", () => ({
  useUserProfileStore: () => ({ getEffectiveProfile: () => null }),
}));
vi.mock("@/tools/rich-text-renderer/RichTextRenderer.vue", () => ({
  default: {},
}));
vi.mock("./PresetBodyToolbar.vue", () => ({ default: {} }));
vi.mock("./PresetAttachmentPicker.vue", () => ({
  default: {
    name: "PresetAttachmentPicker",
    methods: { resetSearch() {} },
    template: "<div />",
  },
}));
vi.mock("./PresetCompositionEditor.vue", () => ({
  default: {
    props: ["modelValue", "initialPartId"],
    emits: ["update:modelValue"],
    template: `<textarea :value="modelValue.parts[0].options[0].content" @input="$emit('update:modelValue', { ...modelValue, parts: [{ ...modelValue.parts[0], options: [{ ...modelValue.parts[0].options[0], content: $event.target.value }] }] })" />`,
  },
}));
vi.mock("../assets/PresetInlineLeaveGuard.vue", () => ({
  default: {
    setup(_: unknown, { expose }: { expose: (value: unknown) => void }) {
      expose({ ask: askToLeave });
      return () => null;
    },
  },
}));
vi.mock("@/tools/llm-chat/composables/settings/useChatSettings", () => ({
  useChatSettings: () => ({ settings: { uiPreferences: {} } }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ getProfileById: vi.fn() }),
}));
vi.mock("@/tools/llm-chat/stores/llmChatStore", () => ({
  useLlmChatStore: () => ({ currentFullSession: null }),
}));
vi.mock("@/tools/llm-chat/macro-engine", () => ({
  MacroRegistry: { getInstance: () => ({ getAllMacros: () => [{}] }) },
  initializeMacroEngine: vi.fn(),
}));
vi.mock("../../utils/agentAssetUtils", () => ({}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { error: vi.fn(), warning: vi.fn() },
}));

const wrappers: ReturnType<typeof shallowMount>[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
  vi.clearAllMocks();
});

// Protect saved-draft/leave contracts through editor events and the public dialog guard.
it.each(["s", "Enter"])(
  "keeps edits typed during a pending Ctrl+%s save dirty and open",
  async (key) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const saveMessage = vi
      .fn()
      .mockImplementationOnce(() => pending)
      .mockResolvedValue(undefined);
    askToLeave.mockResolvedValue("continue");
    const wrapper = shallowMount(PresetMessageEditor, {
      props: {
        visible: true,
        isEditMode: true,
        initialForm: {
          role: "system",
          content: "",
          presetComposition: {
            version: 1,
            separator: "",
            parts: [
              {
                id: "text",
                kind: "choice",
                selectedOptionId: "text-version",
                options: [{ id: "text-version", content: "submitted" }],
              },
            ],
          },
        },
        saveMessage,
      },
      global: {
        stubs: {
          BaseDialog: {
            name: "BaseDialog",
            props: ["beforeClose"],
            template:
              '<div><slot name="content" /><slot name="footer" /></div>',
          },
          PresetCompositionEditor: false,
          PresetInlineLeaveGuard: false,
        },
      },
    });
    wrappers.push(wrapper);
    const input = wrapper.get("textarea");
    await input.trigger("keydown", { key, ctrlKey: true });
    expect(saveMessage).toHaveBeenCalledTimes(1);
    await input.setValue("typed during save");
    finish();
    await flushPromises();
    expect(
      saveMessage.mock.calls[0][0].presetComposition.parts[0].options[0].content
    ).toBe("submitted");
    expect(wrapper.emitted("update:visible")).toBeUndefined();
    const beforeClose = wrapper
      .getComponent({ name: "BaseDialog" })
      .props("beforeClose");
    expect(await beforeClose()).toBe(false);
    expect(askToLeave).toHaveBeenCalledTimes(1);

    await input.trigger("keydown", { key: "Enter", ctrlKey: true });
    await flushPromises();
    expect(
      saveMessage.mock.calls[1][0].presetComposition.parts[0].options[0].content
    ).toBe("typed during save");
    expect(wrapper.emitted("update:visible")).toEqual([[false]]);
  }
);

// Entry contract: composition starts with one selected version and preserves the original body.
it.each(["", "  <description>原文</description> {{CHAR}}\n"])(
  "starts composition editing directly and preserves the original body %j",
  async (content) => {
    const saveMessage = vi.fn().mockResolvedValue(undefined);
    askToLeave.mockResolvedValue("continue");
    const wrapper = shallowMount(PresetMessageEditor, {
      props: {
        visible: true,
        isEditMode: false,
        initialForm: { role: "system", name: "Rules", content },
        saveMessage,
      },
      global: {
        stubs: {
          BaseDialog: {
            name: "BaseDialog",
            props: ["beforeClose"],
            template:
              '<div><slot name="content" /><slot name="footer" /></div>',
          },
          ElRadioGroup: {
            name: "ElRadioGroup",
            props: ["modelValue"],
            emits: ["change"],
            template: "<div><slot /></div>",
          },
          PresetInlineLeaveGuard: false,
        },
      },
    });
    wrappers.push(wrapper);
    const modeControl = wrapper
      .findAllComponents({ name: "ElRadioGroup" })
      .find((group) => group.attributes("aria-label") === "内容形式")!;
    modeControl.vm.$emit("change", "composition");
    await wrapper.vm.$nextTick();

    const editor = wrapper.getComponent(PresetCompositionEditor);
    const draft: PresetComposition = JSON.parse(
      JSON.stringify(editor.props("modelValue"))
    );
    expect(compilePresetComposition(draft).content).toBe(content);
    expect(draft.parts).toHaveLength(1);
    const choice = draft.parts[0];
    expect(editor.props("initialPartId")).toBe(choice.id);
    expect(choice.selectedOptionId).toBe(choice.options[0].id);
    const beforeClose = wrapper
      .getComponent({ name: "BaseDialog" })
      .props("beforeClose");
    expect(await beforeClose()).toBe(false);

    choice.options[0].content = "new alternative";
    editor.vm.$emit("update:modelValue", draft);
    await wrapper.vm.$nextTick();
    await wrapper
      .get(".preset-message-editor")
      .trigger("keydown", { key: "s", ctrlKey: true });
    await flushPromises();
    expect(saveMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "system",
        name: "Rules",
        content: "",
        presetComposition: draft,
      })
    );
    expect(
      compilePresetComposition(saveMessage.mock.calls[0][0].presetComposition)
        .content
    ).toBe("new alternative");
    expect(wrapper.emitted("update:visible")).toBeUndefined();
  }
);

it("keeps one confirmed new greeting across Ctrl+S, cancel and reopening", async () => {
  const wrapper = shallowMount(AgentGreetingEditor, {
    global: {
      plugins: [ElementPlus],
      provide: { "agent-editor-history": {}, "agent-edit-form": {} },
      stubs: {
        PresetMessageEditor: false,
        RichCodeEditor: false,
        PresetBodyToolbar: { inheritAttrs: false, template: "<div />" },
        BaseDialog: {
          props: ["modelValue"],
          template:
            '<div v-if="modelValue"><slot name="content" /><slot name="footer" /></div>',
        },
        ElButton: { template: "<button><slot /></button>" },
      },
    },
  });
  wrappers.push(wrapper);
  const button = (text: string) =>
    wrapper.findAll("button").find((button) => button.text() === text)!;
  const saves = () =>
    (wrapper.emitted("update:modelValue") ?? []).map(
      ([greetings]) => greetings as GreetingMessage[]
    );
  const saveShortcut = async () => {
    await wrapper
      .get("textarea")
      .trigger("keydown", { key: "s", ctrlKey: true });
    await flushPromises();
  };

  await button("添加").trigger("click");
  await wrapper.get("textarea").setValue("first");
  await saveShortcut();
  await wrapper.setProps({ modelValue: saves()[0] });
  await saveShortcut();
  expect(saves()).toHaveLength(1);

  await wrapper.get("textarea").setValue("second");
  await saveShortcut();
  expect(saves()[1]).toEqual([{ ...saves()[0][0], content: "second" }]);
  await wrapper.setProps({ modelValue: saves()[1] });
  await wrapper.get("textarea").setValue("discard this");
  await button("取消").trigger("click");
  await flushPromises();
  expect(wrapper.find("textarea").exists()).toBe(false);
  expect(saves()).toHaveLength(2);

  await wrapper.get(".greeting-item").trigger("click");
  expect(wrapper.get("textarea").element.value).toBe("second");
  await button("保存").trigger("click");
  await flushPromises();
  expect(saves()).toHaveLength(2);

  await wrapper.setProps({ modelValue: saves()[0] });
  await wrapper.get(".greeting-item").trigger("click");
  expect(wrapper.get("textarea").element.value).toBe("first");
});

it("discards an unconfirmed composition after a Ctrl+S in agent settings", async () => {
  const saveMessage = vi.fn();
  const initialForm = {
    role: "system" as const,
    content: "",
    presetAttachments: [{ assetId: "picture" }],
    presetComposition: {
      version: 1 as const,
      separator: "",
      parts: [
        {
          id: "text",
          kind: "choice" as const,
          selectedOptionId: "version",
          options: [{ id: "version", content: "original" }],
        },
      ],
    },
  };
  const wrapper = shallowMount(PresetMessageEditor, {
    props: { visible: true, isEditMode: true, initialForm, saveMessage },
    global: {
      provide: { "agent-editor-history": {} },
      stubs: {
        BaseDialog: {
          name: "BaseDialog",
          props: ["beforeClose"],
          template: '<div><slot name="content" /><slot name="footer" /></div>',
        },
        PresetCompositionEditor: false,
        PresetAttachmentPicker: false,
      },
    },
  });
  wrappers.push(wrapper);
  const input = wrapper.get("textarea");
  await input.setValue("confirmed");
  await input.trigger("keydown", { key: "s", ctrlKey: true });
  await flushPromises();
  await input.setValue("unconfirmed");
  const guard = wrapper
    .getComponent({ name: "BaseDialog" })
    .props("beforeClose");
  expect(await guard()).toBe(true);
  expect(saveMessage).toHaveBeenCalledTimes(1);
  expect(initialForm.presetComposition.parts[0].options[0].content).toBe(
    "original"
  );
  const [saved] = saveMessage.mock.calls[0];
  expect(compilePresetComposition(saved.presetComposition).content).toBe(
    "confirmed"
  );
  expect(saved.presetAttachments).toEqual([{ assetId: "picture" }]);
  await wrapper.setProps({ visible: false, initialForm: saved });
  await wrapper.setProps({ visible: true });
  expect(input.element.value).toBe("confirmed");
});
