import { createPinia, disposePinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import type { StartupEnableCommand } from "@/shared/runtime/startup";
import type { VcpRuntimeSnapshot } from "@/shared/vcp/runtime";
const {
  listTools,
  loadConfig,
  saveConfig,
  readRuntime,
  command,
  clear,
  readStartup,
  saveStartup,
  handlers,
} = vi.hoisted(() => ({
  listTools: vi.fn(),
  loadConfig: vi.fn(),
  saveConfig: vi.fn(),
  readRuntime: vi.fn(),
  command: vi.fn(),
  clear: vi.fn(),
  readStartup: vi.fn(),
  saveStartup: vi.fn(),
  handlers: new Map<string, () => void>(),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("@/platform/native/events", () => ({
  listen: async (name: string, handler: () => void) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  },
}));
vi.mock("@/services/background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: {
    call(method: string, payload: unknown) {
      if (method === "tools.list") return listTools();
      if (method === "startup.read" && payload === null) return readStartup();
      if (method === "startup.setEnabled") return saveStartup(payload);
      throw Error(`Unexpected backend method: ${method}`);
    },
  },
}));
vi.mock("@/services/backend-vcp-runtime-client", () => ({
  vcpRuntimeClient: { read: readRuntime, command, clear },
}));
vi.mock("@/services/backend-vcp-settings-client", async () => {
  const { defaultVcpConfig } = await import("@/shared/vcp/settings");
  return {
    createVcpSettingsClient: () => ({
      read: async () => ({
        config: { ...defaultVcpConfig(), ...(await loadConfig()) },
        revision: "initial",
      }),
      save: saveConfig,
    }),
  };
});
vi.mock("@/composables/useDetachedManager", async () => {
  const { ref } = await import("vue");
  return { useDetachedManager: () => ({ detachedComponents: ref([]) }) };
});
import { toolCatalog } from "@/services/tool-catalog";
import { useStartupStore } from "@/stores/startupStore";
import { useVcpStore } from "../stores/vcpConnectorStore";
import { useVcpRuntimeStore } from "../stores/vcpRuntimeStore";
function snapshot(sequence = 0): VcpRuntimeSnapshot {
  return {
    generation: "fixture",
    revision: sequence,
    sequence,
    desired: false,
    connection: { status: "disconnected", reconnectAttempts: 0 },
    endpoints: {
      observer: "disconnected",
      log: "disconnected",
      distributed: "disconnected",
    },
    error: "",
    historyError: "",
    messages: Array.from(
      { length: sequence },
      (_, i) => ({ type: "vcp_log", timestamp: i, data: { content: String(i) } })
    ),
    distributed: {
      nodeId: null,
      status: "disconnected",
      lastHeartbeat: null,
      exposedTools: [],
      pendingExposedTools: [],
      bridgeManifests: [],
      bridgeRevision: 0,
      bridgeStatus: "idle",
    },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
describe("VCP window projection", () => {
  let pinia: ReturnType<typeof createPinia>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    handlers.clear();
    pinia = createPinia();
    setActivePinia(pinia);
    loadConfig.mockResolvedValue({
      wsUrl: "ws://fixture.invalid",
      vcpKey: "fixture-key",
      notificationMode: "off",
    });
    saveConfig.mockResolvedValue({ revision: "saved" });
    readRuntime.mockImplementation(async () => snapshot());
    command.mockImplementation(async () => snapshot());
    clear.mockResolvedValue({ sequence: 1 });
    const startup = (enabled = false, revision = "initial") => ({
      generation: "fixture",
      tasks: [
        {
          id: "vcp-connector",
          label: "VCP",
          revision,
          state: { enabled, consecutiveFailures: 0 },
        },
      ],
    });
    readStartup.mockResolvedValue(startup());
    saveStartup.mockImplementation(async (command: StartupEnableCommand) => {
      const next = startup(command.enabled, command.operationId);
      readStartup.mockResolvedValue(next);
      return next;
    });
  });
  afterEach(() => {
    disposePinia(pinia);
    vi.useRealTimers();
  });
  it("flushes manual connection edits and retains operation identity on retry", async () => {
    const store = useVcpStore();
    await store.initPromise;
    saveConfig.mockRejectedValueOnce(Error("save unavailable"));
    store.updateConfig({ vcpKey: "next" });
    expect(await store.connect()).toBe(false);
    expect(command).not.toHaveBeenCalled();
    expect(store.settingsDirty).toBe(true);
    const original = structuredClone(saveConfig.mock.calls[0][0]);
    expect(await store.connect()).toBe(true);
    expect(saveConfig.mock.calls[1][0]).toEqual(original);
    expect(command).toHaveBeenCalledWith("connect");
  });
  it("a disconnect supersedes a manual connect still waiting for its save receipt", async () => {
    const store = useVcpStore();
    await store.initPromise;
    const held = deferred<{ revision: string }>();
    saveConfig.mockReturnValueOnce(held.promise);
    store.updateConfig({ vcpKey: "next" });
    const pending = store.connect();
    expect(await store.disconnect()).toBe(true);
    held.resolve({ revision: "saved" });
    expect(await pending).toBe(false);
    expect(command.mock.calls).toEqual([["disconnect"]]);
  });
  it("uses the shared backend startup switch while manual connection remains independent", async () => {
    const store = useVcpStore();
    await store.initPromise;
    const startup = useStartupStore();
    expect(await startup.setEnabled("vcp-connector", true)).toBe(true);
    expect(store.autoConnect).toBe(true);
    const revision = startup.snapshot?.tasks[0]?.revision;
    store.autoConnect = false;
    await flushPromises();
    expect(saveStartup).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: "vcp-connector",
        enabled: false,
        expectedRevision: revision,
      })
    );
    expect(store.autoConnect).toBe(false);
    expect(command).not.toHaveBeenCalled();
    expect(await store.connect()).toBe(true);
    expect(command).toHaveBeenCalledWith("connect");
    expect(store.autoConnect).toBe(false);
  });
  it("connects with the saved draft when auto-connect is enabled in the connector", async () => {
    const store = useVcpStore();
    await store.initPromise;
    store.updateConfig({ wsUrl: "ws://updated.invalid" });
    const held = deferred<{ revision: string }>();
    saveConfig.mockReturnValueOnce(held.promise);
    store.autoConnect = true;
    await flushPromises();
    expect(store.autoConnect).toBe(true);
    expect(saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ wsUrl: "ws://updated.invalid" }),
      })
    );
    expect(command).not.toHaveBeenCalled();
    held.resolve({ revision: "saved" });
    await flushPromises();
    expect(command).toHaveBeenCalledExactlyOnceWith("connect");
  });
  it("reports a failed selected endpoint and retries with the current draft", async () => {
    const partial = snapshot();
    partial.desired = true;
    partial.connection.status = "connected";
    partial.endpoints = {
      observer: "connected",
      log: "disconnected",
      distributed: "connected",
    };
    const recovered = snapshot();
    recovered.desired = true;
    recovered.revision = 1;
    recovered.connection.status = "connected";
    recovered.endpoints = {
      observer: "connected",
      log: "connected",
      distributed: "connected",
    };
    readRuntime.mockResolvedValue(partial);
    command.mockResolvedValue(recovered);
    const store = useVcpStore();
    await store.initPromise;
    expect(store.connectionError).toBeTruthy();
    store.updateConfig({ vcpKey: "updated-fixture-key" });
    expect(await store.reconnect()).toBe(true);
    expect(saveConfig).toHaveBeenCalledBefore(command);
    expect(command).toHaveBeenCalledExactlyOnceWith("reconnect");
    expect(store.connectionError).toBe("");
  });
  it("pause freezes only this view, resuming catches up and disposal releases observation", async () => {
    readRuntime.mockResolvedValue(snapshot(1));
    const store = useVcpStore();
    await store.initPromise;
    store.togglePause();
    readRuntime.mockResolvedValue(snapshot(2));
    await useVcpRuntimeStore().refresh();
    expect(store.messages).toEqual(snapshot(1).messages);
    store.togglePause();
    expect(store.messages).toEqual(snapshot(2).messages);
    disposePinia(pinia);
    expect(handlers.has("vcp-runtime://changed")).toBe(false);
    expect(command).not.toHaveBeenCalled();
  });
  it("updates an open tool list when a bridge connects during a catalog read, then removes disconnected tools", async () => {
    const runtime = useVcpRuntimeStore();
    await runtime.initPromise;
    const slow = deferred<[]>();
    const tool = { id: "vcp:Notes", methods: [], enabled: true };
    listTools.mockReturnValueOnce(slow.promise).mockResolvedValueOnce([tool]);
    const opening = toolCatalog.refresh();
    const ready = snapshot(1);
    ready.distributed.bridgeRevision = 1;
    readRuntime.mockResolvedValue(ready);
    await runtime.refresh();
    slow.resolve([]);
    await opening;
    await flushPromises();
    expect(toolCatalog.get(tool.id)).toEqual(tool);

    readRuntime.mockResolvedValue({ ...ready, revision: 2 });
    await runtime.refresh();
    await flushPromises();
    expect(listTools).toHaveBeenCalledTimes(2);
    listTools.mockResolvedValueOnce([]);
    const offline = snapshot(3);
    offline.distributed.bridgeRevision = 2;
    readRuntime.mockResolvedValue(offline);
    await runtime.refresh();
    await flushPromises();
    expect(toolCatalog.get(tool.id)).toBeUndefined();
  });
  it("keeps displayed message identity across heartbeat snapshots", async () => {
    readRuntime.mockResolvedValue(snapshot(2));
    const store = useVcpStore();
    await store.initPromise;
    const original = store.messages;
    readRuntime.mockResolvedValue({
      ...snapshot(2),
      revision: 3,
      connection: {
        status: "connected",
        reconnectAttempts: 0,
        lastPingTime: 100,
      },
    });
    await useVcpRuntimeStore().refresh();
    expect(store.connection.lastPingTime).toBe(100);
    expect(store.messages).toBe(original);
    expect(store.filteredMessages[0]).toBe(original[0]);
  });
  it("retains existing message identities when capped history appends and trims", async () => {
    readRuntime.mockResolvedValue(snapshot(3));
    const runtime = useVcpRuntimeStore();
    await runtime.initPromise;
    const original = runtime.snapshot!.messages;
    const appended = snapshot(5);
    appended.messages = appended.messages.slice(-3);
    readRuntime.mockResolvedValue(appended);
    await runtime.refresh();
    expect(runtime.snapshot!.messages[0]).toBe(original[2]);
    expect(runtime.snapshot!.messages).toEqual(snapshot(5).messages.slice(-3));

    const retained = runtime.snapshot!.messages[2];
    readRuntime.mockResolvedValue({
      ...snapshot(5),
      revision: 6,
      messages: [snapshot(5).messages[4]],
    });
    await runtime.refresh();
    expect(runtime.snapshot!.messages).toEqual([retained]);
    expect(runtime.snapshot!.messages[0]).toBe(retained);
  });
  it("treats messages after clear or history restore as new entries", async () => {
    readRuntime.mockResolvedValue(snapshot(2));
    const runtime = useVcpRuntimeStore();
    await runtime.initPromise;
    const original = runtime.snapshot!.messages;
    // 清空消耗一个序列号；即使新消息内容相同，也属于新的历史项。
    readRuntime.mockResolvedValue({
      ...snapshot(4),
      messages: [snapshot(1).messages[0]],
    });
    await runtime.refresh();
    expect(runtime.snapshot!.messages[0]).toEqual(original[0]);
    expect(runtime.snapshot!.messages[0]).not.toBe(original[0]);
    const afterClear = runtime.snapshot!.messages[0];
    readRuntime.mockResolvedValue({
      ...snapshot(4),
      generation: "restored",
      messages: [snapshot(1).messages[0]],
    });
    await runtime.refresh();
    expect(runtime.snapshot!.messages[0]).not.toBe(afterClear);
  });
  it("keeps the same clear operation after an uncertain reply until explicit reload", async () => {
    readRuntime.mockResolvedValue(snapshot(2));
    const runtime = useVcpRuntimeStore();
    await runtime.initPromise;
    clear.mockRejectedValueOnce(Error("reply lost"));
    expect(await runtime.clearMessages()).toBe(false);
    const original = structuredClone(clear.mock.calls[0][0]);
    await runtime.refresh();
    expect(runtime.error).toBe("reply lost");
    readRuntime.mockResolvedValue(snapshot(0));
    expect(await runtime.clearMessages()).toBe(true);
    expect(clear.mock.calls[1][0]).toEqual(original);
    expect(original.expectedSequence).toBe(2);
  });
  it("drops stale responses after a newer generation has been observed", async () => {
    const runtime = useVcpRuntimeStore();
    await runtime.initPromise;
    const old = deferred<VcpRuntimeSnapshot>();
    command.mockReturnValueOnce(old.promise);
    const pending = runtime.command("reconnect");
    readRuntime.mockResolvedValue({ ...snapshot(3), generation: "new" });
    await runtime.refresh();
    old.resolve({ ...snapshot(8), generation: "old" });
    await pending;
    expect(runtime.snapshot?.generation).toBe("new");
    expect(runtime.snapshot?.sequence).toBe(3);
  });
});
