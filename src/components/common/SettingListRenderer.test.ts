// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { defineComponent } from "vue";
import ElementPlus from "element-plus";
import { expect, it, vi } from "vitest";
import SettingListRenderer from "./SettingListRenderer.vue";
vi.mock("./PromptEditor.vue", () => ({ default: { template: "<div />" } }));
vi.mock("./LlmModelSelector.vue", () => ({ default: { template: "<div />" } }));
it("reveals both a closed group and its lazy editor without changing settings", async () => {
  const editor = defineComponent({
    template: '<textarea aria-label="嵌套编辑器" :value="modelValue" />',
    props: ["modelValue"],
  });
  const settings = { text: "kept" };
  const wrapper = mount(SettingListRenderer, {
    props: {
      settings,
      items: [
        {
          id: "nested",
          label: "规则",
          hint: "",
          keywords: "rules",
          modelPath: "text",
          component: editor,
          groupCollapsible: { name: "advanced", title: "高级" },
          collapsible: { name: "editor", title: "编辑" },
        },
      ],
    },
    global: { plugins: [ElementPlus] },
  });
  expect(wrapper.find("textarea").exists()).toBe(false);
  await wrapper.vm.revealSetting("nested");
  await flushPromises();
  expect(wrapper.findAll('[role="button"][aria-expanded="true"]')).toHaveLength(
    2
  );
  expect(wrapper.get("textarea").element.value).toBe("kept");
  expect(settings).toEqual({ text: "kept" });
  expect(wrapper.emitted("update:settings")).toBeUndefined();
  wrapper.unmount();
});
