// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { defineComponent, h } from "vue";
import { it, expect } from "vitest";
import SettingItemRenderer from "./SettingItemRenderer.vue";
const control = defineComponent({
  name: "DataControl",
  props: ["modelValue"],
  emits: ["update:modelValue"],
  setup: () => () => h("input"),
});
it("renders external metadata literally and binds edits to the exact plugin key", () => {
  const label = "{{ (globalThis.__pluginSettingExecuted = true) }}";
  const hint =
    '<img src=x onerror="globalThis.__pluginSettingExecuted=true">' + label;
  const wrapper = mount(SettingItemRenderer, {
    props: {
      settings: { plugins: { "plugin.with.dots": {}, other: { kept: 1 } } },
      item: {
        id: "plugin:one",
        plainText: true,
        label,
        hint,
        keywords: "",
        component: "ElInput",
        modelPath: 'plugins["plugin.with.dots"].field',
        defaultValue: "fallback",
      },
    },
    global: {
      stubs: {
        ElFormItem: {
          props: ["label"],
          template: "<section><header>{{label}}</header><slot/></section>",
        },
        ElInput: control,
        PromptEditor: true,
        LlmModelSelector: true,
      },
    },
  });
  try {
    expect(wrapper.get("header").text()).toBe(label);
    expect(wrapper.get(".form-hint").text()).toBe(hint);
    expect(wrapper.find("img").exists()).toBe(false);
    expect((globalThis as any).__pluginSettingExecuted).toBeUndefined();
    expect(wrapper.findComponent(control).props("modelValue")).toBe("fallback");
    wrapper.findComponent(control).vm.$emit("update:modelValue", "edited");
    expect(wrapper.emitted("update:settings")?.[0]?.[0]).toEqual({
      plugins: { "plugin.with.dots": { field: "edited" }, other: { kept: 1 } },
    });
  } finally {
    wrapper.unmount();
    delete (globalThis as any).__pluginSettingExecuted;
  }
});
