// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shallowMount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { defineComponent, h } from "vue";
import CookieLab from "../components/cookie/CookieLab.vue";
const mocks = vi.hoisted(() => ({ call: vi.fn(), invalidated: () => {} }));
vi.mock("@/services/background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: { call: mocks.call },
}));
vi.mock("@/platform/native/events", () => ({
  listen: vi.fn(async (_: string, handler: () => void) => {
    mocks.invalidated = handler;
    return vi.fn();
  }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { warning: vi.fn(), success: vi.fn() },
}));
vi.mock("element-plus", () => ({
  ElMessageBox: { confirm: vi.fn(async () => {}) },
}));
const Dialog = defineComponent({
  props: ["modelValue"],
  setup(props, { slots }) {
    return () =>
      props.modelValue
        ? h("section", { class: "dialog" }, [
            slots.content?.(),
            slots.footer?.(),
          ])
        : null;
  },
});
const Input = defineComponent({
  props: ["modelValue"],
  emits: ["update:modelValue"],
  setup(props, { emit }) {
    return () =>
      h("input", {
        value: props.modelValue,
        onInput: (e: Event) =>
          emit("update:modelValue", (e.target as HTMLInputElement).value),
      });
  },
});
const Card = defineComponent({
  props: ["profile"],
  emits: ["edit"],
  setup(props, { emit }) {
    return () =>
      h(
        "button",
        { onClick: () => emit("edit", props.profile.id) },
        "Edit " + props.profile.name
      );
  },
});
const fixture = () => ({
  profile: {
    id: "identity-a",
    name: "Original",
    domain: "example.test",
    cookies: [],
    localStorage: { token: "fixture-retain" },
    isActive: false,
    createdAt: "",
    updatedAt: "",
  },
  revision: "a".repeat(64),
});
let rows = [fixture()];
let view: ReturnType<typeof shallowMount>;
let mutate = vi.fn<(body: unknown) => Promise<unknown>>();
beforeEach(async () => {
  vi.clearAllMocks();
  rows = [fixture()];
  mutate = vi.fn<(body: unknown) => Promise<unknown>>();
  mocks.call.mockImplementation(async (method: string, body: unknown) =>
    method === "distilleryCookies.list"
      ? structuredClone({
          items: rows,
          revision: "b".repeat(64),
          encrypted: true,
        })
      : mutate(body)
  );
  setActivePinia(createPinia());
  view = shallowMount(CookieLab, {
    global: {
      renderStubDefaultSlot: true,
      stubs: {
        BaseDialog: Dialog,
        ElTable: { render: () => h("div") },
        CookieProfileCard: Card,
        ElInput: Input,
        ElButton: { template: "<button><slot /></button>" },
        CookieOperationStatus: false,
      },
    },
  });
  await flushPromises();
});
afterEach(() => view.unmount());
async function click(label: string, dialog = false) {
  const root = dialog ? view.find(".dialog") : view;
  const button = root.findAll("button").find((b) => b.text() === label);
  expect(button).toBeDefined();
  await button!.trigger("click");
  await flushPromises();
}
const name = () => view.find('input[placeholder="如：知乎-主号"]');
const accepted = () => ({
  revision: "c".repeat(64),
  entities: [{ id: "identity-a", revision: "d".repeat(64) }],
});
// Cross-window updates and uncertain receipts preserve user edits and their fixed save version.
it("keeps newer draft edits and LocalStorage through invalidation and original-command retry", async () => {
  mutate
    .mockRejectedValueOnce(Error("Receipt unavailable"))
    .mockResolvedValue(accepted());
  await click("Edit Original");
  await name().setValue("First draft");
  await click("保存", true);
  const original = structuredClone(mutate.mock.calls[0][0]);
  rows[0] = {
    ...fixture(),
    profile: { ...fixture().profile, name: "Other window" },
    revision: "e".repeat(64),
  };
  mocks.invalidated();
  await flushPromises();
  await name().setValue("Later draft");
  await click("重试原操作", true);
  expect(mutate.mock.calls[1][0]).toEqual(original);
  expect((name().element as HTMLInputElement).value).toBe("Later draft");
  await click("保存", true);
  expect(mutate.mock.calls[2][0]).toMatchObject({
    expectedRevision: "d".repeat(64),
    profile: { name: "Later draft", localStorage: { token: "fixture-retain" } },
  });
});
// An older operation can finish without rebasing or dismissing a newly selected/new identity draft.
it("isolates a later new draft from a former editor's delayed save receipt", async () => {
  let resolve!: (value: unknown) => void;
  mutate
    .mockImplementationOnce(
      () =>
        new Promise((yes) => {
          resolve = yes;
        })
    )
    .mockResolvedValue(accepted());
  await click("Edit Original");
  await name().setValue("Saved first");
  await click("保存", true);
  await click("新建");
  await name().setValue("New account");
  await view
    .find('input[placeholder="如：zhihu.com"]')
    .setValue("new.example.test");
  resolve(accepted());
  await flushPromises();
  expect((name().element as HTMLInputElement).value).toBe("New account");
  await click("创建", true);
  expect(mutate.mock.calls[1][0]).toMatchObject({
    expectedRevision: null,
    profile: {
      id: expect.any(String),
      name: "New account",
      domain: "new.example.test",
    },
  });
  expect(mutate.mock.calls[1][0]).not.toMatchObject({
    profile: { id: "identity-a" },
  });
});
