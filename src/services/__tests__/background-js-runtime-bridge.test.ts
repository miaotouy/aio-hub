import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/platform/native/core";
import { getBackgroundRuntimeHost } from "@/platform/modules/background-runtime";
import { BackgroundJsRuntimeBridge } from "../background-js-runtime-bridge";

const bus = vi.hoisted(() => ({ runtime: "tauri" }));
vi.mock("@/platform/core/env", () => ({
  get currentPlatformRuntime() {
    return bus.runtime;
  },
}));
vi.mock("@/platform/modules/background-runtime", () => ({
  getBackgroundRuntimeHost: vi.fn(() => null),
}));

let bridge: BackgroundJsRuntimeBridge;
beforeEach(() => {
  bus.runtime = "tauri";
  vi.mocked(getBackgroundRuntimeHost).mockReturnValue(null);
  vi.clearAllMocks();
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command) => {
      if (command === "background_runtime_start")
        return { available: true, ready: true, generation: 1 };
      if (command === "background_runtime_call") return { pong: true };
      throw new Error(`unexpected command: ${command}`);
    });
  bridge = new BackgroundJsRuntimeBridge();
});
afterEach(async () => {
  await bridge.stop();
  vi.useRealTimers();
});

describe("background JavaScript runtime bridge", () => {
  it("preserves native structured configuration errors for retry classification", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "background_runtime_start")
        return { available: true, ready: true, generation: 1 };
      throw {
        code: "CHANNEL_CONFIGURATION_INVALID",
        message: "渠道已停用",
        retryable: false,
      };
    });
    await expect(
      bridge.call("channels.resolveCandidates", null)
    ).rejects.toMatchObject({
      name: "Error",
      code: "CHANNEL_CONFIGURATION_INVALID",
      message: "渠道已停用",
      retryable: false,
    });
  });

  it("starts one Tauri Worker and dispatches calls through the native host", async () => {
    await Promise.all([bridge.start(), bridge.start()]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("background_runtime_start");
    await expect(bridge.call("runtime.ping", null)).resolves.toEqual({
      pong: true,
    });
    expect(invoke).toHaveBeenLastCalledWith("background_runtime_call", {
      protocolVersion: 2,
      method: "runtime.ping",
      payload: null,
      timeoutMs: 30_000,
    });
  });

  it("does not dispatch after the bridge is stopped", async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementationOnce(async () => ({
      available: true,
      ready: true,
      generation: 1,
    }));
    vi.mocked(invoke).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve))
    );
    const pending = bridge.call("runtime.ping", null);
    const rejected = expect(pending).rejects.toThrow(
      "Background JS Runtime bridge stopped"
    );
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    await bridge.stop();
    await rejected;
    finish({ pong: true });
  });

  it("routes Electron calls through its host adapter", async () => {
    bus.runtime = "electron";
    const host = {
      start: vi.fn(async () => ({
        available: true,
        ready: true,
        generation: 1,
      })),
      call: vi.fn().mockResolvedValue({ pong: true }),
    };
    vi.mocked(getBackgroundRuntimeHost).mockReturnValue(host);
    await expect(bridge.call("runtime.ping", null)).resolves.toEqual({
      pong: true,
    });
    expect(host.call).toHaveBeenCalledWith("runtime.ping", null, 30_000);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("retries startup after the runtime is temporarily unavailable", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("worker unavailable"));
    await expect(bridge.start()).rejects.toThrow("worker unavailable");
    await expect(bridge.call("runtime.ping", null)).resolves.toEqual({
      pong: true,
    });
    expect(invoke).toHaveBeenCalledWith("background_runtime_start");
  });
});
