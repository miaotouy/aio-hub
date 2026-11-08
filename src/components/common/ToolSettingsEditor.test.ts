// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, type VueWrapper } from "@vue/test-utils";
import { defineComponent, h, nextTick } from "vue";
import { expect, it } from "vitest";
import ToolSettingsEditor from "./ToolSettingsEditor.vue";
import type { ToolArguments } from "@/shared/runtime/tools";
const makeControl = (name: string) =>
  defineComponent({
    name,
    props: ["modelValue", "type", "showPassword", "precision"],
    emits: ["update:modelValue", "change"],
    setup:
      (_, { attrs }) =>
      () =>
        h("input", attrs),
  });
const control = makeControl("TextSettingInput"),
  numberControl = makeControl("NumberSettingInput"),
  booleanControl = makeControl("BooleanSettingInput");
const stubs = {
  ElInput: control,
  ElInputNumber: numberControl,
  ElSelect: booleanControl,
  ElOption: true,
  ElButton: { template: "<button><slot /></button>" },
};
it("round-trips literal setting keys and explicit false, zero and empty string while retaining unknown saved fields", async () => {
  let wrapper: VueWrapper<InstanceType<typeof ToolSettingsEditor>>;
  wrapper = mount(ToolSettingsEditor, {
    props: {
      fields: [
        {
          name: "literal.key",
          type: "string",
          secret: true,
          description: '<img src=x onerror="alert(1)">',
        },
        { name: "count", type: "integer", defaultValue: 3 },
        { name: "flag", type: "boolean", defaultValue: true },
      ],
      modelValue: { future: { retain: true } },
      "onUpdate:modelValue": (value: ToolArguments) => {
        void wrapper.setProps({ modelValue: value });
      },
    },
    global: { stubs },
  });
  const input = wrapper
    .find('[data-tool-setting="literal.key"]')
    .findComponent(control);
  expect(input.props("type")).toBe("password");
  expect(
    wrapper.find('[data-tool-setting="literal.key"] .field-description').element
      .textContent
  ).toBe('<img src=x onerror="alert(1)">');
  input.vm.$emit("update:modelValue", "");
  await nextTick();
  wrapper
    .find('[data-tool-setting="count"]')
    .findComponent(numberControl)
    .vm.$emit("update:modelValue", 0);
  await nextTick();
  wrapper
    .find('[data-tool-setting="flag"]')
    .findComponent(booleanControl)
    .vm.$emit("update:modelValue", "false");
  await nextTick();
  expect(wrapper.props().modelValue).toEqual({
    future: { retain: true },
    "literal.key": "",
    count: 0,
    flag: false,
  });
  await wrapper
    .find('[data-tool-setting="literal.key"] button')
    .trigger("click");
  expect(wrapper.props().modelValue).toEqual({
    future: { retain: true },
    count: 0,
    flag: false,
  });
  wrapper.unmount();
});
it("keeps malformed JSON drafts unapplied, reports validity, and commits the expected JSON type", async () => {
  const wrapper = mount(ToolSettingsEditor, {
    props: {
      fields: [{ name: "options", type: "object" }],
      modelValue: { options: { saved: true } },
    },
    global: { stubs },
  });
  const input = wrapper.findComponent(control);
  input.vm.$emit("update:modelValue", "{broken");
  await nextTick();
  expect(wrapper.emitted("valid")?.slice(-1)[0]).toEqual([false]);
  expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  expect(wrapper.emitted("draft")?.slice(-1)[0]).toEqual([true]);
  input.vm.$emit("change", "[]");
  await nextTick();
  expect(wrapper.emitted("valid")?.slice(-1)[0]).toEqual([false]);
  input.vm.$emit("update:modelValue", '{"nested":[false,0,""]}');
  input.vm.$emit("change", '{"nested":[false,0,""]}');
  await nextTick();
  expect(wrapper.emitted("update:modelValue")?.slice(-1)[0]).toEqual([
    { options: { nested: [false, 0, ""] } },
  ]);
  expect(wrapper.emitted("valid")?.slice(-1)[0]).toEqual([true]);
  expect(wrapper.emitted("draft")?.slice(-1)[0]).toEqual([false]);
  input.vm.$emit("change", "");
  await nextTick();
  expect(wrapper.emitted("update:modelValue")?.slice(-1)[0]).toEqual([{}]);
  expect(wrapper.emitted("draft")?.slice(-1)[0]).toEqual([false]);
  wrapper.unmount();
});
