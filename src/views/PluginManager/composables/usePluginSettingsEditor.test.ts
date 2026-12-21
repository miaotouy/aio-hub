// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { effectScope, ref, nextTick, type EffectScope } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { usePluginSettingsEditor } from "./usePluginSettingsEditor";
import type { PluginSettingsSnapshot } from "@/shared/runtime/plugins";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  changed: undefined as (() => void) | undefined,
  stop: vi.fn(),
}));
vi.mock("@/services/backend-plugin-client", () => ({
  backendPluginClient: { readSettings: mocks.read, saveSettings: mocks.save },
}));
vi.mock("@/platform/native/events", () => ({
  listen: async (_name: string, changed: () => void) => {
    mocks.changed = changed;
    return mocks.stop;
  },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle() {} }),
}));
const snapshot = (
  id = "first",
  name = "saved",
  revision = "initial"
): PluginSettingsSnapshot => ({
  id,
  revision,
  schemaRevision: "schema",
  schema: {
    version: "1",
    properties: {
      name: {
        id: "name",
        label: "Name",
        component: "ElInput",
        modelPath: "name",
        defaultValue: "default",
      },
    },
  },
  values: { name, private: "hidden" },
  publicValues: { name },
});
it("keeps the draft and drops retry when the installed settings format requires an update", async () => {
  const editor = scope.run(() => usePluginSettingsEditor(() => "first"))!;
  await flushPromises();
  editor.update({ name: "draft" });
  mocks.save.mockRejectedValueOnce(
    Object.assign(Error("Please update the plugin"), {
      code: "PLUGIN_SETTINGS_UPDATE_REQUIRED",
    })
  );
  expect(await editor.save()).toBe(false);
  expect(editor.state.value).toMatchObject({
    snapshot: null,
    draft: { name: "draft" },
    pending: null,
    error: "Please update the plugin",
  });
  expect(await editor.save()).toBe(false);
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(await editor.reload()).toBe(true);
  expect(editor.state.value?.draft).toEqual({ name: "saved" });
});
let scope: EffectScope;
beforeEach(() => {
  vi.clearAllMocks();
  scope = effectScope();
  mocks.read.mockImplementation(async (id: string) => snapshot(id));
});
afterEach(() => scope.stop());
// Public contracts: draft preservation, retry identity, selection isolation and authoritative reload.
it("keeps drafts and uncertain commands through invalidation and retries the accepted identity", async () => {
  const editor = scope.run(() => usePluginSettingsEditor(() => "first"))!;
  await flushPromises();
  editor.update({ name: "draft" });
  mocks.changed!();
  await flushPromises();
  expect(editor.state.value?.draft.name).toBe("draft");
  expect(mocks.read).toHaveBeenCalledTimes(1);
  mocks.save
    .mockRejectedValueOnce(Error("reply unavailable"))
    .mockResolvedValueOnce(snapshot("first", "draft", "accepted"));
  expect(await editor.save()).toBe(false);
  const original = structuredClone(mocks.save.mock.calls[0][0]);
  mocks.changed!();
  editor.update({ name: "later" });
  expect(editor.state.value?.draft.name).toBe("draft");
  expect(editor.state.value?.pending).not.toBeNull();
  mocks.read.mockResolvedValue(snapshot("first", "draft", "accepted"));
  expect(await editor.save()).toBe(true);
  await flushPromises();
  expect(mocks.save.mock.calls[1][0]).toEqual(original);
  expect(editor.state.value?.snapshot?.revision).toBe("accepted");
  scope.stop();
  expect(mocks.stop).toHaveBeenCalledTimes(1);
});
it("keeps per-plugin edits and ignores obsolete reads without moving data into the next selection", async () => {
  const selected = ref<string | undefined>("first"),
    editor = scope.run(() => usePluginSettingsEditor(() => selected.value))!;
  await flushPromises();
  editor.update({ name: "first draft" });
  let release!: (s: PluginSettingsSnapshot) => void;
  mocks.read.mockImplementationOnce(
    () =>
      new Promise<PluginSettingsSnapshot>((r) => {
        release = r;
      })
  );
  selected.value = "second";
  await nextTick();
  selected.value = "third";
  await nextTick();
  await flushPromises();
  expect(editor.state.value?.id).toBe("third");
  release(snapshot("second", "late second"));
  await flushPromises();
  expect(editor.state.value?.draft.name).toBe("saved");
  selected.value = "first";
  await nextTick();
  expect(editor.state.value?.draft.name).toBe("first draft");
  expect(editor.state.value?.dirty).toBe(true);
});
it("retains conflicted edits until explicit reload accepts the latest schema and drops the uncertain command", async () => {
  const editor = scope.run(() => usePluginSettingsEditor(() => "first"))!;
  await flushPromises();
  editor.update({ name: "stale" });
  mocks.save.mockRejectedValueOnce(Error("configuration changed"));
  await editor.save();
  const latest = {
    ...snapshot("first", "external", "new"),
    schemaRevision: "new-schema",
  };
  mocks.read.mockResolvedValue(latest);
  mocks.changed!();
  await flushPromises();
  expect(editor.state.value?.draft.name).toBe("stale");
  expect(await editor.reload()).toBe(true);
  expect(editor.state.value?.pending).toBeNull();
  expect(editor.state.value?.draft.name).toBe("external");
  mocks.save.mockResolvedValue(latest);
  editor.update({ name: "after reload" });
  await editor.save();
  expect(mocks.save.mock.calls[1][0]).toMatchObject({
    expectedRevision: "new",
    schemaRevision: "new-schema",
    values: { name: "after reload" },
  });
});
