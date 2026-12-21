// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { nextTick, watchEffect } from "vue";
import {
  createPluginProjection,
  type PluginProjectionPorts,
} from "../plugin-projection";
import type {
  PluginCatalogSnapshot,
  PluginRuntimeSnapshot,
  PluginStatesSave,
  PluginStatesSnapshot,
} from "../../shared/runtime/plugins";
function fixture() {
  const catalog: PluginCatalogSnapshot = {
    entries: [
      {
        id: "fixture",
        revision: "one",
        devMode: false,
        installPath: "/fixture",
        manifest: {
          id: "fixture",
          name: "Fixture",
          description: "fixture",
          author: "AIO",
          version: "1",
          host: { appVersion: "*", apiVersion: 3 },
          type: "sidecar",
          methods: [{ name: "echo", parameters: [], returnType: "object" }],
        },
      },
    ],
    failures: [],
  };
  const runtime: PluginRuntimeSnapshot = {
    generation: "owner",
    entries: [
      {
        id: "fixture",
        enabled: true,
        status: "running",
        sourceRevision: "one",
      },
    ],
  };
  let policies: PluginStatesSnapshot = { revision: "first", enabledStates: {} };
  let changed = () => {};
  const stop = vi.fn();
  const ports: PluginProjectionPorts = {
    catalog: vi.fn(async () => structuredClone(catalog)),
    readRuntime: vi.fn(async () => structuredClone(runtime)),
    refreshRuntime: vi.fn(async () => structuredClone(runtime)),
    readStates: vi.fn(async () => structuredClone(policies)),
    saveStates: vi.fn(async (command: PluginStatesSave) => {
      policies = {
        revision: "next",
        enabledStates: { fixture: command.states.fixture! },
      };
      return structuredClone(policies);
    }),
    observe: vi.fn(async (notify) => {
      changed = notify;
      return stop;
    }),
  };
  const projection = createPluginProjection(ports);
  return {
    projection,
    ports,
    catalog,
    runtime,
    changed: () => changed(),
    stop,
  };
}
describe("backend-owned plugin projection", () => {
  it("reactively releases the pending control after saving without requiring a list refresh", async () => {
    const f = fixture();
    await f.projection.connect();
    const selected = f.projection.list.value[0];
    const observed: boolean[] = [];
    const stop = watchEffect(() => {
      observed.push(selected.changing ?? false);
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const save = vi.mocked(f.ports.saveStates).getMockImplementation()!;
    vi.mocked(f.ports.saveStates).mockImplementation(async (command) => {
      await gate;
      return save(command);
    });
    const operation = f.projection.setEnabled("fixture", false);
    await nextTick();
    expect(observed).toEqual([false, true]);
    release();
    await operation;
    await nextTick();
    expect(observed[observed.length - 1]).toBe(false);
    stop();
    f.projection.dispose();
  });

  it("retains selected model identity while projecting saved policy and actual availability independently", async () => {
    const f = fixture();
    await f.projection.connect();
    const selected = f.projection.list.value[0];
    f.runtime.entries[0].status = "pending";
    await f.projection.refresh();
    expect(f.projection.list.value[0]).toBe(selected);
    expect(selected).toMatchObject({
      desiredEnabled: true,
      enabled: false,
      runtimeStatus: "pending",
    });
    expect(f.projection.states.fixture).toEqual({
      enabled: false,
      isBroken: false,
    });
    await f.projection.setEnabled("fixture", false);
    expect(selected).toMatchObject({
      desiredEnabled: false,
      enabled: false,
      changing: false,
    });
    expect(f.ports.refreshRuntime).toHaveBeenCalledOnce();
    f.projection.dispose();
  });
  it("keeps a replacement unavailable until its own revision starts", async () => {
    const f = fixture();
    await f.projection.connect();
    const plugin = f.projection.list.value[0];
    expect(plugin.enabled).toBe(true);
    f.catalog.entries[0].revision = "two";
    await f.projection.refresh();
    expect(plugin.enabled).toBe(false);
    f.runtime.entries[0].sourceRevision = "two";
    await f.projection.refresh();
    expect(plugin.enabled).toBe(true);
    f.projection.dispose();
  });
  it("retries an uncertain policy save with the same durable command and rejects opposite intent until refreshed", async () => {
    const f = fixture();
    await f.projection.connect();
    vi.mocked(f.ports.saveStates).mockRejectedValueOnce(
      Error("connection lost")
    );
    await expect(f.projection.setEnabled("fixture", false)).rejects.toThrow();
    const command = vi.mocked(f.ports.saveStates).mock.calls[0][0];
    await expect(f.projection.setEnabled("fixture", true)).rejects.toThrow();
    await f.projection.setEnabled("fixture", false);
    expect(vi.mocked(f.ports.saveStates).mock.calls[1][0]).toEqual(command);
    f.projection.dispose();
  });
  it("observes before reading and rereads when invalidated in flight", async () => {
    const f = fixture();
    const original = vi.mocked(f.ports.catalog).getMockImplementation()!;
    vi.mocked(f.ports.catalog)
      .mockImplementationOnce(async () => {
        expect(f.ports.observe).toHaveBeenCalledOnce();
        f.changed();
        return { entries: [], failures: [] };
      })
      .mockImplementation(original);
    await f.projection.connect();
    expect(f.projection.list.value).toHaveLength(1);
    expect(f.ports.catalog).toHaveBeenCalledTimes(2);
    f.projection.dispose();
  });
  it("keeps the last usable list after read failure and disconnects observers without changing backend policy", async () => {
    const f = fixture();
    await f.projection.connect();
    const selected = f.projection.list.value[0];
    vi.mocked(f.ports.catalog).mockRejectedValueOnce(Error("disconnected"));
    await expect(f.projection.refresh()).rejects.toThrow();
    expect(f.projection.list.value[0]).toBe(selected);
    expect(f.projection.error.value).toBeTruthy();
    f.projection.dispose();
    expect(f.stop).toHaveBeenCalledOnce();
    expect(f.ports.saveStates).not.toHaveBeenCalled();
    expect(f.ports.refreshRuntime).not.toHaveBeenCalled();
  });
});

it("keeps chat settings scoped to a running source revision and clears the projection on retirement", async () => {
  const f = fixture();
  f.runtime.entries[0].chatSettings = [
    {
      title: "Settings",
      items: [
        {
          id: "field",
          label: "Field",
          component: "ElInput",
          modelPath: 'plugins["fixture"].field',
        },
      ],
    },
  ];
  await f.projection.connect();
  expect(f.projection.chatSettings.value[0]).toMatchObject({
    pluginId: "fixture",
    pluginName: "Fixture",
  });
  const copy = f.projection.chatSettings.value[0];
  copy.sections[0].title = "caller";
  expect(f.runtime.entries[0].chatSettings[0].title).toBe("Settings");
  f.runtime.entries[0].sourceRevision = "older";
  await f.projection.refresh();
  expect(f.projection.chatSettings.value).toEqual([]);
  f.runtime.entries[0].sourceRevision = "one";
  await f.projection.refresh();
  expect(f.projection.chatSettings.value).toHaveLength(1);
  f.runtime.entries[0].status = "failed";
  await f.projection.refresh();
  expect(f.projection.chatSettings.value).toEqual([]);
  f.runtime.entries[0].status = "running";
  await f.projection.refresh();
  f.projection.dispose();
  expect(f.projection.chatSettings.value).toEqual([]);
});
