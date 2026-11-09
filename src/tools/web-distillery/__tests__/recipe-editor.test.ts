// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shallowMount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { defineComponent, h } from "vue";
import RecipeMetaDrawer from "../components/interactive/RecipeMetaDrawer.vue";
import { useWebDistilleryStore } from "../stores/store";
const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("@/services/background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: { call: mocks.call },
}));
vi.mock("../core/cookie-profile-store", () => ({
  cookieProfileStore: {
    list: vi.fn(async () => ({
      profiles: [],
      revision: "a".repeat(64),
      encrypted: true,
    })),
  },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { warning: vi.fn(), success: vi.fn() },
}));
vi.mock("element-plus", () => ({
  ElMessageBox: { confirm: vi.fn(async () => {}) },
}));
const recipe = (id: string) => ({
  id,
  name: id,
  domain: "example.test",
  createdAt: "",
  updatedAt: "",
  useCount: 0,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
const Drawer = defineComponent({
  setup(_, { slots }) {
    return () => h("section", [slots.default?.(), slots.footer?.()]);
  },
});
let wrapper: ReturnType<typeof shallowMount>;
beforeEach(() => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
  useWebDistilleryStore().setCurrentRecipe(recipe("first"), "a".repeat(64));
  wrapper = shallowMount(RecipeMetaDrawer, {
    props: { modelValue: true },
    global: {
      renderStubDefaultSlot: true,
      stubs: {
        ElDrawer: Drawer,
        ElButton: { template: "<button><slot /></button>" },
      },
    },
  });
});
afterEach(() => wrapper.unmount());
const click = async (label: string) => {
  const button = wrapper
    .findAll("button")
    .find((b) => b.text().includes(label));
  expect(button).toBeDefined();
  await button!.trigger("click");
};
// Saving the former recipe may finish, but its receipt must never rebase or close a newly selected editor.
it("keeps a newly selected draft and its pending save intact when an earlier save finishes", async () => {
  const response = deferred<unknown>();
  mocks.call.mockReturnValueOnce(response.promise);
  await click("确认保存");
  const store = useWebDistilleryStore();
  store.setCurrentRecipe(recipe("second"), "b".repeat(64));
  store.recipeDraft!.name = "Second draft";
  store.isDraftDirty = true;
  const pending = {
    type: "delete" as const,
    operationId: "second-operation",
    id: "second",
    expectedRevision: "b".repeat(64),
  };
  store.recipePendingMutation = pending;
  response.resolve({ id: "first", revision: "c".repeat(64), deleted: false });
  await flushPromises();
  expect(store.recipeDraft).toMatchObject({
    id: "second",
    name: "Second draft",
  });
  expect(store.recipeDraftRevision).toBe("b".repeat(64));
  expect(store.recipePendingMutation).toEqual(pending);
  expect(store.isDraftDirty).toBe(true);
  expect(wrapper.emitted("update:modelValue")).toBeUndefined();
});
// Reload is an explicit replacement of the confirmed draft, never permission to replace a later selection.
it("ignores a reload response after the user selects another recipe", async () => {
  mocks.call.mockRejectedValueOnce(Error("Save receipt unavailable"));
  await click("确认保存");
  await flushPromises();
  const response = deferred<unknown>();
  mocks.call.mockReturnValueOnce(response.promise);
  await click("重新加载");
  await flushPromises();
  expect(mocks.call).toHaveBeenLastCalledWith("distilleryRecipes.get", {
    id: "first",
  });
  const store = useWebDistilleryStore();
  store.setCurrentRecipe(recipe("second"), "b".repeat(64));
  store.recipeDraft!.name = "Keep this draft";
  store.isDraftDirty = true;
  response.resolve({
    recipe: recipe("first"),
    revision: "c".repeat(64),
    builtin: false,
  });
  await flushPromises();
  expect(store.recipeDraft).toMatchObject({
    id: "second",
    name: "Keep this draft",
  });
  expect(store.recipeDraftRevision).toBe("b".repeat(64));
  expect(store.isDraftDirty).toBe(true);
});
