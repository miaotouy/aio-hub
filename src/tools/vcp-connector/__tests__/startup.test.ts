import { createPinia, disposePinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises } from "@vue/test-utils";
import type { VcpRuntimeSnapshot } from "@/shared/vcp/runtime";
const {
  loadConfig,
  saveConfig,
  readRuntime,
  command,
  clear,
  readStartup,
  saveStartup,
  handlers,
} = vi.hoisted(() => ({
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
vi.mock("@/utils/configManager", () => ({
  createConfigManager: () => ({
    load: async () => ({}),
    save: vi.fn(),
    saveDebounced: vi.fn(),
  }),
}));
vi.mock("@/platform/native/events", () => ({
  listen: async (name: string, handler: () => void) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  },
}));
vi.mock("@/services/backend-startup-client", () => ({
  backendStartupClient: { read: readStartup, setEnabled: saveStartup },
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
vi.mock("@/composables/useNotification", () => ({
  useNotification: () => ({
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: {
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));
import { useStartupStore } from "@/stores/startupStore";
import { useVcpStore } from "../stores/vcpConnectorStore";
import { useVcpRuntimeStore } from "../stores/vcpRuntimeStore";
import { VcpConnectorRegistry } from "../vcp-connector.registry";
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
      (_, i) =>
        ({ type: "vcp_log", timestamp: i, data: { content: String(i) } }) as any
    ),
    distributed: {
      nodeId: null,
      status: "disconnected",
      lastHeartbeat: null,
      exposedTools: [],
      pendingExposedTools: [],
      bridgeManifests: [],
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
    const startup = (enabled = false) => ({
      generation: "fixture",
      tasks: [
        {
          id: "vcp-connector",
          label: "VCP",
          revision: "saved",
          state: { enabled, consecutiveFailures: 0 },
        },
      ],
    });
    readStartup.mockResolvedValue(startup());
    saveStartup.mockImplementation(async (command) => {
      const next = startup(command.enabled);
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
    await store.disconnect();
    held.resolve({ revision: "saved" });
    await pending;
    expect(command.mock.calls).toEqual([["disconnect"]]);
    await new VcpConnectorRegistry().onStartup();
    expect(command.mock.calls).toEqual([["disconnect"]]);
  });
  it("uses the shared backend startup switch while manual connection remains independent", async () => {
    const store = useVcpStore();
    await store.initPromise;
    const startup = useStartupStore();
    await startup.setEnabled("vcp-connector", true);
    expect(store.autoConnect).toBe(true);
    store.autoConnect = false;
    await flushPromises();
    expect(saveStartup.mock.calls[1][0]).toMatchObject({
      id: "vcp-connector",
      enabled: false,
      expectedRevision: "saved",
    });
    expect(store.autoConnect).toBe(false);
    await store.connect();
    expect(command).toHaveBeenCalledWith("connect");
  });
  it("pause freezes only this view, resuming catches up and disposal releases observation", async () => {
    readRuntime.mockResolvedValue(snapshot(1));
    const store = useVcpStore();
    await store.initPromise;
    store.togglePause();
    readRuntime.mockResolvedValue(snapshot(2));
    await useVcpRuntimeStore().refresh();
    expect(store.messages).toHaveLength(1);
    store.togglePause();
    expect(store.messages).toHaveLength(2);
    disposePinia(pinia);
    expect(handlers.has("vcp-runtime://changed")).toBe(false);
    expect(command).not.toHaveBeenCalled();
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
    expect(runtime.snapshot!.messages).toHaveLength(3);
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
    await nextTick();
  });
});
