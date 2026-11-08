// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { createContextPipelineState } from "../contextPipelineState";
import type {
  ChatPipelineSettingsSave,
  ChatPipelineSettingsSnapshot,
} from "@/shared/runtime/chat-pipeline-settings";
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function fixture() {
  let value: ChatPipelineSettingsSnapshot = {
    processors: [
      {
        id: "core",
        name: "Core",
        description: "Core",
        priority: 100,
        isCore: true,
      },
      {
        id: "optional",
        name: "Optional",
        description: "Optional",
        priority: 200,
      },
    ],
    settings: {
      enabledProcessorIds: ["core", "optional"],
      orderedProcessorIds: ["core", "optional"],
    },
    defaults: {
      enabledProcessorIds: ["core", "optional"],
      orderedProcessorIds: ["core", "optional"],
    },
    revision: "a".repeat(64),
  };
  const client = {
    read: vi.fn(async () => structuredClone(value)),
    save: vi.fn(async (command: ChatPipelineSettingsSave) => {
      value = {
        ...value,
        settings: structuredClone(command.settings),
        revision: "b".repeat(64),
      };
      return { revision: value.revision };
    }),
  };
  const onError = vi.fn(),
    state = createContextPipelineState(client, onError);
  return {
    client,
    state,
    onError,
    get value() {
      return value;
    },
    setValue: (next: ChatPipelineSettingsSnapshot) => {
      value = next;
    },
  };
}
it("submits toggles and order as revision-bound settings, then adopts the accepted catalogue", async () => {
  const f = fixture();
  await f.state.refresh();
  expect(await f.state.setProcessorEnabled("optional", false)).toBe(true);
  expect(f.client.save.mock.calls[0][0]).toMatchObject({
    expectedRevision: "a".repeat(64),
    settings: {
      enabledProcessorIds: ["core"],
      orderedProcessorIds: ["core", "optional"],
    },
  });
  expect(f.state.enabledProcessorIds.value).toEqual(["core"]);
  expect(await f.state.reorderProcessors(["optional", "core"])).toBe(true);
  expect(f.client.save.mock.calls[1][0].expectedRevision).toBe("b".repeat(64));
  expect(f.state.processors.value.map((p) => p.id)).toEqual([
    "optional",
    "core",
  ]);
  expect(await f.state.resetToDefaults()).toBe(true);
  expect(f.state.enabledProcessorIds.value).toEqual(["core", "optional"]);
  expect(f.state.canEdit.value).toBe(true);
});
it("retains a failed draft across notifications and retries the exact accepted-operation identity", async () => {
  const f = fixture();
  await f.state.refresh();
  f.client.save.mockRejectedValueOnce(Error("Lost acknowledgement"));
  expect(await f.state.setProcessorEnabled("optional", false)).toBe(false);
  const first = structuredClone(f.client.save.mock.calls[0][0]);
  expect(f.state.error.value).toBe("Lost acknowledgement");
  expect(f.state.canEdit.value).toBe(false);
  expect(f.state.enabledProcessorIds.value).toEqual(["core"]);
  const reads = f.client.read.mock.calls.length;
  await f.state.refresh();
  expect(f.client.read).toHaveBeenCalledTimes(reads);
  expect(await f.state.retrySave()).toBe(true);
  expect(f.client.save.mock.calls[1][0]).toEqual(first);
  expect(f.state.hasPendingSave.value).toBe(false);
  expect(f.state.error.value).toBe("");
  expect(f.onError).toHaveBeenCalledOnce();
});
it("keeps a conflicted selection until an explicit reload adopts the other editor's snapshot", async () => {
  const f = fixture();
  await f.state.refresh();
  f.client.save.mockRejectedValueOnce(
    Error("Newer configuration; reload required")
  );
  await f.state.reorderProcessors(["optional", "core"]);
  f.setValue({
    ...f.value,
    revision: "c".repeat(64),
    settings: { ...f.value.settings, enabledProcessorIds: ["core"] },
  });
  expect(f.state.processors.value.map((p) => p.id)).toEqual([
    "optional",
    "core",
  ]);
  expect(await f.state.refresh(true)).toBe(true);
  expect(f.state.processors.value.map((p) => p.id)).toEqual([
    "core",
    "optional",
  ]);
  expect(f.state.enabledProcessorIds.value).toEqual(["core"]);
  expect(f.state.hasPendingSave.value).toBe(false);
});
it("rereads after a notification arriving during initial discovery so a late old snapshot cannot win", async () => {
  const f = fixture(),
    held = deferred<ChatPipelineSettingsSnapshot>();
  f.client.read.mockReturnValueOnce(held.promise);
  const loading = f.state.refresh();
  f.setValue({
    ...f.value,
    settings: { ...f.value.settings, enabledProcessorIds: ["core"] },
    revision: "b".repeat(64),
  });
  const notified = f.state.refresh();
  held.resolve({
    ...f.value,
    settings: {
      ...f.value.settings,
      enabledProcessorIds: ["core", "optional"],
    },
    revision: "a".repeat(64),
  });
  await Promise.all([loading, notified]);
  expect(f.state.enabledProcessorIds.value).toEqual(["core"]);
  expect(f.client.read).toHaveBeenCalledTimes(2);
});
it("releases observation while an already submitted backend save continues independently", async () => {
  const f = fixture(),
    held = deferred<{ revision: string }>();
  await f.state.refresh();
  f.client.save.mockReturnValueOnce(held.promise);
  const saving = f.state.setProcessorEnabled("optional", false);
  expect(f.state.saving.value).toBe(true);
  f.state.stop();
  held.resolve({ revision: "b".repeat(64) });
  expect(await saving).toBe(false);
  expect(f.client.save).toHaveBeenCalledOnce();
  expect(f.state.enabledProcessorIds.value).toEqual(["core"]);
});
