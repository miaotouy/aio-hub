// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import {
  defaultSkillConfig,
  type SkillSettingsSave,
  type SkillSettingsSnapshot,
} from "@/shared/runtime/skill-settings";
import { createSkillSettingsState } from "../stores/skillSettingsState";
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function fixture() {
  let value: SkillSettingsSnapshot = {
    revision: "initial",
    config: defaultSkillConfig(),
  };
  const accepted = new Map<string, string>();
  const client = {
    read: vi.fn(async () => structuredClone(value)),
    save: vi.fn(async (command: SkillSettingsSave) => {
      const prior = accepted.get(command.operationId);
      if (prior) return { revision: prior };
      if (command.expectedRevision !== value.revision)
        throw new Error("技能配置已在其他窗口更新，请重新加载");
      value = {
        config: structuredClone(command.config),
        revision: crypto.randomUUID(),
      };
      accepted.set(command.operationId, value.revision);
      return { revision: value.revision };
    }),
  };
  const error = vi.fn(),
    state = createSkillSettingsState(client, error);
  return {
    state,
    client,
    error,
    update() {
      value = {
        config: { ...value.config, autoActivate: true },
        revision: "remote",
      };
    },
  };
}
it("retains uncertain writes and their identity, then saves edits made while awaiting a receipt without losing either revision", async () => {
  const { state, client } = fixture();
  await state.refresh();
  const save = client.save.getMockImplementation()!;
  client.save.mockImplementationOnce(async (command) => {
    await save(command);
    throw new Error("fixture disconnected");
  });
  state.config.value.enabled = false;
  expect(await state.save()).toBe(false);
  const original = structuredClone(client.save.mock.calls[0][0]);
  expect(state.hasPendingSave.value).toBe(true);
  client.read.mockRejectedValueOnce(new Error("fixture reload unavailable"));
  expect(await state.refresh(true)).toBe(false);
  expect(state.hasPendingSave.value).toBe(true);
  const held = deferred<{ revision: string }>();
  client.save.mockImplementationOnce(async (command) => {
    const result = await save(command);
    await held.promise;
    return result;
  });
  const retry = state.save();
  state.config.value.runtimeSettings.python.command = "fixture-python";
  await state.save(); // The active write retains ownership; the newer draft follows its receipt.
  held.resolve({ revision: "ignored" });
  expect(await retry).toBe(true);
  await vi.waitFor(() => expect(client.save).toHaveBeenCalledTimes(3));
  await vi.waitFor(() => expect(state.saving.value).toBe(false));
  expect(client.save.mock.calls[1][0]).toEqual(original);
  expect(client.save.mock.calls[2][0]).toMatchObject({
    config: {
      enabled: false,
      runtimeSettings: { python: { command: "fixture-python" } },
    },
  });
  expect(state.dirty.value).toBe(false);
  expect((await client.read()).config).toEqual(state.config.value);
});
it("refreshes clean projections, keeps dirty/conflicting drafts, and only replaces them after explicit reload", async () => {
  const { state, client, update } = fixture();
  await state.refresh();
  update();
  expect(await state.refresh()).toBe(true);
  expect(state.config.value.autoActivate).toBe(true);
  state.config.value.enabled = false;
  update();
  expect(await state.refresh()).toBe(false);
  expect(state.config.value.enabled).toBe(false);
  // A changed revision must be detected even if another editor restores the same values.
  client.save.mockRejectedValueOnce(new Error("fixture conflict"));
  expect(await state.save()).toBe(false);
  expect(state.error.value).toBe("fixture conflict");
  expect(state.config.value.enabled).toBe(false);
  expect(await state.refresh(true)).toBe(true);
  expect(state.config.value.enabled).toBe(true);
  expect(state.hasPendingSave.value).toBe(false);
});
it("isolates late reads from edits and disposal, preserving the previous complete projection on read failure", async () => {
  const { state, client } = fixture();
  await state.refresh();
  const held = deferred<SkillSettingsSnapshot>();
  client.read.mockReturnValueOnce(held.promise);
  const refresh = state.refresh();
  state.config.value.enabled = false;
  held.resolve({ config: defaultSkillConfig(), revision: "late" });
  expect(await refresh).toBe(false);
  expect(state.config.value.enabled).toBe(false);
  client.read.mockRejectedValueOnce(new Error("fixture read failed"));
  expect(await state.refresh(true)).toBe(false);
  expect(state.config.value.enabled).toBe(false);
  client.read.mockReturnValueOnce(held.promise);
  const pending = state.refresh(true);
  state.stop();
  expect(await pending).toBe(false);
  expect(state.config.value.enabled).toBe(false);
});
