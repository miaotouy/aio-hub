// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { defineComponent } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import BackendToolSettingsForm from "./BackendToolSettingsForm.vue";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  events: new Map<string, () => void>(),
  release: vi.fn(),
}));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: {
    getToolSettings: mocks.read,
    saveToolSettings: mocks.save,
  },
}));
vi.mock("@/platform/native/events", () => ({
  listen: vi.fn(async (event, callback) => {
    mocks.events.set(event, callback);
    return mocks.release;
  }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle() {} }),
}));
const schema = "a".repeat(64),
  revision = "b".repeat(64);
const snapshot = (rev = revision) => ({
  toolId: "vcp:Fixture",
  revision: rev,
  schemaRevision: schema,
  fields: [{ name: "mode", type: "string", defaultValue: "default" }],
  settings: { mode: "saved", future: true },
});
const editor = defineComponent({
  name: "ToolSettingsEditor",
  props: ["fields", "modelValue"],
  emits: ["update:modelValue", "valid", "draft"],
  template: "<div />",
});
const stubs = {
  ToolSettingsEditor: editor,
  ElButton: {
    template: '<button :disabled="$attrs.disabled"><slot /></button>',
  },
  ElAlert: {
    props: ["title"],
    template: '<div role="alert">{{ title }}</div>',
  },
};
const wrappers: ReturnType<typeof mount>[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount());
  vi.clearAllMocks();
  mocks.events.clear();
});
it("keeps an open draft across invalidation, saves only the chosen tool, and releases window subscriptions", async () => {
  mocks.read.mockResolvedValue(snapshot());
  mocks.save.mockResolvedValue({
    ...snapshot("c".repeat(64)),
    settings: { mode: "draft", future: true },
  });
  const w = mount(BackendToolSettingsForm, {
    props: { toolId: "vcp:Fixture" },
    global: { stubs },
  });
  wrappers.push(w);
  await flushPromises();
  const form = w.findComponent(editor);
  form.vm.$emit("update:modelValue", {
    ...form.props("modelValue"),
    mode: "draft",
  });
  await flushPromises();
  mocks.read.mockResolvedValue({
    ...snapshot("d".repeat(64)),
    settings: { mode: "other window" },
  });
  mocks.events.get("tool-settings://changed")!();
  await flushPromises();
  expect(form.props("modelValue")).toEqual({ mode: "draft", future: true });
  await w.findAll("button")[0].trigger("click");
  await flushPromises();
  expect(mocks.save).toHaveBeenCalledWith({
    toolId: "vcp:Fixture",
    expectedRevision: revision,
    schemaRevision: schema,
    settings: { mode: "draft", future: true },
  });
  w.unmount();
  wrappers.pop();
  expect(mocks.release).toHaveBeenCalledTimes(2);
});
it("blocks saving invalid editor input and preserves schema-conflicted drafts until explicit reload", async () => {
  mocks.read.mockResolvedValue(snapshot());
  mocks.save.mockRejectedValue(new Error("fields changed"));
  const w = mount(BackendToolSettingsForm, {
    props: { toolId: "vcp:Fixture" },
    global: { stubs },
  });
  wrappers.push(w);
  await flushPromises();
  let form = w.findComponent(editor);
  form.vm.$emit("update:modelValue", { mode: "draft" });
  form.vm.$emit("valid", false);
  await flushPromises();
  expect(w.findAll("button")[0].attributes("disabled")).toBeDefined();
  form.vm.$emit("valid", true);
  await flushPromises();
  await w.findAll("button")[0].trigger("click");
  await flushPromises();
  expect(form.props("modelValue")).toEqual({ mode: "draft" });
  expect(w.find('[role="alert"]').text()).toBe("fields changed");
  mocks.read.mockResolvedValue({
    ...snapshot("e".repeat(64)),
    schemaRevision: "f".repeat(64),
    fields: [{ name: "newField", type: "integer" }],
    settings: { newField: 4 },
  });
  await w.findAll("button")[1].trigger("click");
  await flushPromises();
  form = w.findComponent(editor);
  expect(form.props("modelValue")).toEqual({ newField: 4 });
  expect(form.props("fields")).toEqual([{ name: "newField", type: "integer" }]);
});
