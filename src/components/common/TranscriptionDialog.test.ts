// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { defineComponent } from "vue";
import { expect, it, vi } from "vitest";
import TranscriptionDialog from "./TranscriptionDialog.vue";
import type { Asset } from "@/types/asset-management";
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: {
    getAssetBasePath: async () => "C:/assets",
    convertToAssetProtocol: () => "asset://fixture",
  },
}));
vi.mock("@/composables/useImageViewer", () => ({
  useImageViewer: () => ({ show: vi.fn() }),
}));
vi.mock("@/platform/native/core", () => ({ convertFileSrc: (p: string) => p }));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ error: vi.fn() }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), error: vi.fn() },
}));
const { confirm } = vi.hoisted(() => ({ confirm: vi.fn(async () => {}) }));
vi.mock("element-plus", () => ({ ElMessageBox: { confirm } }));
vi.mock("./RichCodeEditor.vue", () => ({
  default: {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template:
      '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
}));
const asset: Asset = {
  id: "asset",
  name: "fixture",
  path: "fixture",
  type: "other",
  sourceModule: "test",
  mimeType: "application/octet-stream",
  size: 1,
  createdAt: "2026-11-10T00:00:00Z",
  origins: [],
  metadata: {
    derived: {
      transcription: {
        path: "derived/fixture.md",
        updatedAt: "2026-11-10T00:00:00Z",
      },
    },
  },
};
const gate = () => {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
function dialog(props: Record<string, unknown>) {
  return mount(TranscriptionDialog, {
    props: { modelValue: true, asset, initialContent: "Original", ...props },
    global: {
      stubs: {
        BaseDialog: defineComponent({
          props: ["modelValue", "beforeClose"],
          emits: ["update:modelValue"],
          methods: {
            async close() {
              if (!this.beforeClose || (await this.beforeClose()))
                this.$emit("update:modelValue", false);
            },
          },
          template:
            '<section v-if="modelValue" tabindex="-1" @keydown.esc="close"><slot name="content"/><slot name="footer"/></section>',
        }),
        DocumentViewer: true,
        FileIcon: true,
        VideoPlayer: true,
        AudioPlayer: true,
        LlmModelSelector: true,
      },
    },
  });
}
it("waits for save acknowledgement and keeps the editable draft after rejection", async () => {
  const pending = gate(),
    save = vi.fn(() => pending.promise),
    wrapper = dialog({ saveContent: save });
  await flushPromises();
  await wrapper.find("textarea").setValue("Local draft");
  await wrapper.find(".btn-primary").trigger("click");
  expect(save).toHaveBeenCalledWith("Local draft");
  expect(wrapper.find(".btn-primary").attributes("disabled")).toBeDefined();
  const cancel = wrapper.findAll(".right-actions button")[0];
  await cancel.trigger("click");
  await wrapper.find("section").trigger("keydown", { key: "Escape" });
  await flushPromises();
  expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  pending.reject(Error("conflict"));
  await flushPromises();
  expect(wrapper.find("textarea").element).toHaveProperty(
    "value",
    "Local draft"
  );
  expect(wrapper.find("[role=alert]").exists()).toBe(true);
  expect(wrapper.find(".btn-primary").attributes("disabled")).toBeUndefined();
  expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  wrapper.unmount();
});
it("waits for delete acknowledgement and preserves content after failure", async () => {
  const pending = gate(),
    confirmation = gate(),
    remove = vi.fn(() => pending.promise),
    wrapper = dialog({ deleteContent: remove }),
    previousConfirmations = confirm.mock.calls.length;
  confirm.mockImplementationOnce(() => confirmation.promise);
  await flushPromises();
  await wrapper.find(".btn-delete-hover").trigger("click");
  await wrapper.find(".btn-delete-hover").trigger("click");
  await wrapper.find("section").trigger("keydown", { key: "Escape" });
  await flushPromises();
  expect(confirm).toHaveBeenCalledTimes(previousConfirmations + 1);
  expect(remove).not.toHaveBeenCalled();
  expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  confirmation.resolve();
  await flushPromises();
  expect(remove).toHaveBeenCalledOnce();
  expect(wrapper.find(".btn-primary").attributes("disabled")).toBeDefined();
  pending.reject(Error("delete failed"));
  await flushPromises();
  expect(wrapper.find("textarea").element).toHaveProperty("value", "Original");
  expect(wrapper.find("[role=alert]").exists()).toBe(true);
  expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  await wrapper.find("section").trigger("keydown", { key: "Escape" });
  await flushPromises();
  expect(wrapper.emitted("update:modelValue")).toEqual([[false]]);
  wrapper.unmount();
});
