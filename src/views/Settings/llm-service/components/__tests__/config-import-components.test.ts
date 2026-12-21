// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.

import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import ConfigImportPanel from "../ConfigImportPanel.vue";
import CreateProfileDialog from "../CreateProfileDialog.vue";
import LlmProfileExportDialog from "../LlmProfileExportDialog.vue";
import { save } from "@/platform/native/dialog";
import { writeTextFile } from "@/platform/native/fs";

enableAutoUnmount(afterEach);

vi.mock("@/composables/useModelMetadata", () => ({
  useModelMetadata: () => ({
    getDisplayIconPath: (path: string) => path,
    getIconPath: () => "",
  }),
}));

vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn() }),
}));

vi.mock("@/utils/customMessage", () => ({
  customMessage: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

const SegmentedStub = defineComponent({
  name: "ElSegmented",
  props: ["modelValue", "options"],
  emits: ["update:modelValue"],
  template: `
    <div class="segmented-stub">
      <button
        v-for="option in options"
        :key="option.value"
        :data-value="option.value"
        @click="$emit('update:modelValue', option.value)"
      >{{ option.label }}</button>
    </div>
  `,
});

const InputStub = defineComponent({
  name: "ElInput",
  inheritAttrs: false,
  props: ["modelValue", "type"],
  emits: ["update:modelValue"],
  template: `
    <textarea
      v-if="type === 'textarea'"
      class="input-stub textarea-stub"
      :value="modelValue"
      @input="$emit('update:modelValue', $event.target.value)"
    />
    <input
      v-else
      class="input-stub"
      :value="modelValue"
      @input="$emit('update:modelValue', $event.target.value)"
    />
  `,
});

const ButtonStub = defineComponent({
  name: "ElButton",
  props: ["disabled", "type", "text", "circle"],
  emits: ["click"],
  template:
    '<button class="button-stub" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
});

const CheckboxStub = defineComponent({
  name: "ElCheckbox",
  props: ["modelValue", "disabled"],
  emits: ["change"],
  template: `
    <input
      class="checkbox-stub"
      type="checkbox"
      :checked="modelValue"
      :disabled="disabled"
      @change="$emit('change', $event.target.checked)"
    />
  `,
});

const RadioStub = defineComponent({
  name: "ElRadio",
  props: ["modelValue", "value", "disabled"],
  emits: ["change"],
  template: `
    <input
      class="radio-stub"
      type="radio"
      :checked="modelValue === value"
      :disabled="disabled"
      @change="$emit('change', value)"
    />
  `,
});

const commonStubs = {
  ElSegmented: SegmentedStub,
  ElInput: InputStub,
  ElButton: ButtonStub,
  ElCheckbox: CheckboxStub,
  ElRadio: RadioStub,
  ElTooltip: { template: "<div><slot /></div>" },
  ElSelect: {
    props: ["modelValue"],
    template: '<select class="select-stub"><slot /></select>',
  },
  ElOption: { template: "<option />" },
};

describe("ConfigImportPanel", () => {
  it("shows all formats and keeps multi-provider candidates selectable", async () => {
    const wrapper = mount(ConfigImportPanel, {
      global: { stubs: commonStubs },
    });

    expect(
      wrapper.findAll(".segmented-stub button").map((item) => item.text())
    ).toEqual(["自动检测", "cURL", "环境变量", "JSON", "TOML"]);

    const config = JSON.stringify({
      provider: {
        anthropic: {
          options: {
            baseURL: "https://proxy.example.com/antigravity/v1",
            apiKey: "claude-secret",
          },
        },
        gemini: {
          options: {
            baseURL: "https://proxy.example.com/antigravity/v1beta",
            apiKey: "gemini-secret",
          },
        },
      },
    });
    await wrapper.find(".textarea-stub").setValue(config);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(wrapper.findAll(".candidate-card")).toHaveLength(2);
    expect(wrapper.find(".selection-summary").text()).toContain("0");

    await wrapper.findAll(".checkbox-stub")[0].setValue(true);
    expect(wrapper.find(".selection-summary").text()).toContain("1");

    const importButton = wrapper
      .findAll(".button-stub")
      .find((button) => button.text().includes("创建选中渠道"));
    expect(importButton).toBeDefined();
    await importButton!.trigger("click");
    expect(wrapper.emitted("import")?.[0]?.[0]).toHaveLength(1);
  });
});

describe("CreateProfileDialog", () => {
  it("opens on presets, preserves the active session, and resets after reopen", async () => {
    const wrapper = mount(CreateProfileDialog, {
      attachTo: document.body,
      props: { visible: true },
      global: {
        plugins: [ElementPlus],
        stubs: {
          BaseDialog: {
            template: '<div class="dialog-stub"><slot name="content" /></div>',
          },
          DynamicIcon: { template: "<span />" },
        },
      },
    });

    const presetPanel = () => wrapper.get(".preset-options");
    const importField = () => wrapper.get<HTMLTextAreaElement>("textarea");
    const switchMode = async (label: "渠道预设" | "粘贴导入") => {
      const option = wrapper
        .findAll(".creation-mode-segmented label")
        .find((item) => item.text() === label);
      expect(option, label).toBeDefined();
      await option!.get('input[type="radio"]').setValue(true);
    };

    expect(presetPanel().isVisible()).toBe(true);
    expect(importField().isVisible()).toBe(false);

    await switchMode("粘贴导入");
    expect(presetPanel().isVisible()).toBe(false);
    expect(importField().isVisible()).toBe(true);
    const draft = "OPENAI_BASE_URL=https://example.com/v1";
    await importField().setValue(draft);
    await switchMode("渠道预设");
    await switchMode("粘贴导入");
    expect(importField().element.value).toBe(draft);

    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    expect(presetPanel().isVisible()).toBe(true);
    expect(importField().isVisible()).toBe(false);
    await switchMode("粘贴导入");
    expect(importField().element.value).toBe("");
  });

  it("can open directly on file import", () => {
    const wrapper = mount(CreateProfileDialog, {
      props: { visible: true, initialMode: "import" },
      global: {
        stubs: {
          ...commonStubs,
          BaseDialog: {
            template: '<div class="dialog-stub"><slot name="content" /></div>',
          },
          ConfigImportPanel: { template: '<div class="config-panel-stub" />' },
          DynamicIcon: { template: "<span />" },
        },
      },
    });

    expect(wrapper.find(".preset-options").attributes("style")).toContain(
      "display: none"
    );
    expect(
      wrapper.find(".config-panel-stub").attributes("style") || ""
    ).not.toContain("display: none");
  });
});

describe("LlmProfileExportDialog", () => {
  it("exports the current profile without secrets by default", async () => {
    vi.mocked(save).mockResolvedValue("C:\\tmp\\channel.json");
    vi.mocked(writeTextFile).mockResolvedValue(undefined);

    const wrapper = mount(LlmProfileExportDialog, {
      props: {
        visible: true,
        selectedProfileId: "profile-1",
        profiles: [
          {
            id: "profile-1",
            name: "Private Channel",
            type: "openai-compatible",
            baseUrl: "https://proxy.example.com/v1",
            apiKeys: ["private-key"],
            enabled: true,
            models: [],
            customHeaders: { Authorization: "Bearer private-token" },
          },
        ],
      },
      global: {
        stubs: {
          BaseDialog: {
            template:
              '<div><slot name="content" /><slot name="footer" /></div>',
          },
          ElButton: ButtonStub,
          ElRadioGroup: { template: "<div><slot /></div>" },
          ElRadioButton: { template: "<button><slot /></button>" },
          ElSwitch: { template: '<input type="checkbox" />' },
          ElAlert: { template: "<div />" },
        },
      },
    });

    await wrapper
      .find('[data-testid="llm-profile-export-submit"]')
      .trigger("click");
    await flushPromises();

    expect(writeTextFile).toHaveBeenCalledOnce();
    const exported = JSON.parse(
      vi.mocked(writeTextFile).mock.calls[0][1] as string
    );
    expect(exported.profiles).toHaveLength(1);
    expect(exported.profiles[0].apiKeys).toEqual([]);
    expect(exported.profiles[0].customHeaders).toEqual({});
    expect(exported.redactedPaths).toContain("profiles[0].apiKeys");
  });
});
