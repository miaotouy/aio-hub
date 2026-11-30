import { beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "./cli";
import { executeRequest } from "./commands";
import { liveInstances, type DevInstance } from "./discovery";
import { validateRequest } from "./protocol";

vi.mock("./commands", () => ({
  executeRequest: vi.fn(async () => ({ ok: true })),
}));
vi.mock("./discovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./discovery")>()),
  liveInstances: vi.fn(),
}));

beforeEach(() => vi.clearAllMocks());

describe("isolated instance discovery", () => {
  it("keeps an empty list successful and directs current-app discovery to control without executing page commands", async () => {
    vi.mocked(liveInstances).mockResolvedValueOnce([]);
    expect(await main(["instances"])).toEqual({
      ok: true,
      instances: [],
      hint: expect.stringContaining("bun run control -- instances"),
    });
    expect(executeRequest).not.toHaveBeenCalled();
  });

  it("returns only public isolated-instance metadata for both hosts", async () => {
    const instance: DevInstance = {
      protocolVersion: 1,
      instanceId: "demo",
      startupId: "startup",
      launcherPid: 12345,
      endpoint: "http://127.0.0.1:9222",
      frontendUrl: "http://localhost:1430",
      dataDir: ".dev-data/example",
      frontendMode: "hmr",
      status: "ready",
      startedAt: "2026-11-30T00:00:00Z",
    };
    vi.mocked(liveInstances).mockResolvedValueOnce([
      instance,
      { ...instance, instanceId: "electron-demo", host: "electron" },
    ]);
    expect(await main(["instances"])).toEqual({
      ok: true,
      instances: ["tauri", "electron"].map((host) => ({
        instanceId: host === "tauri" ? "demo" : "electron-demo",
        host,
        status: "ready",
        frontendMode: "hmr",
        startedAt: instance.startedAt,
        error: undefined,
      })),
    });
    expect(executeRequest).not.toHaveBeenCalled();
  });
});

describe("double-click control contract", () => {
  it("sends a native double-click request using the same scoped targeting and timeout options as click", async () => {
    await main([
      "dblclick",
      "--instance",
      "preview",
      "--window",
      "main",
      "--css",
      ".tab-name",
      "--scope",
      ".tabs-header",
      "--timeout",
      "5000",
    ]);
    expect(executeRequest).toHaveBeenCalledExactlyOnceWith({
      instance: "preview",
      window: "main",
      timeoutMs: 5000,
      steps: [
        { op: "dblclick", target: { css: ".tab-name", scope: ".tabs-header" } },
      ],
    });
  });

  it("accepts double clicks in batches and rejects missing or ambiguous targeting before execution", () => {
    const step = {
      op: "dblclick",
      target: { role: "button", name: "Keep open" },
    };
    expect(validateRequest({ steps: [step] }).steps).toEqual([step]);
    expect(() => validateRequest({ steps: [{ op: "dblclick" }] })).toThrow();
    expect(() =>
      validateRequest({
        steps: [{ op: "dblclick", target: { css: ".tab", testid: "tab" } }],
      })
    ).toThrow();
  });

  it("forwards one-shot click modifiers and rejects invalid modifier batches", async () => {
    await main(["click", "--css", ".file-item", "--modifiers", "Alt"]);
    expect(executeRequest).toHaveBeenCalledExactlyOnceWith({
      instance: undefined,
      window: undefined,
      timeoutMs: undefined,
      steps: [
        { op: "click", target: { css: ".file-item" }, modifiers: ["Alt"] },
      ],
    });
    const step = {
      op: "click",
      target: { css: ".file-item" },
      modifiers: ["Alt"],
    };
    expect(validateRequest({ steps: [step] }).steps).toEqual([step]);
    expect(() =>
      validateRequest({ steps: [{ ...step, modifiers: ["CapsLock"] }] })
    ).toThrow();
    expect(() =>
      validateRequest({ steps: [{ ...step, modifiers: ["Alt", "Alt"] }] })
    ).toThrow();
  });

  it("rejects unrelated flags for double-click commands", async () => {
    await expect(
      main(["dblclick", "--css", ".tab", "--text", "unexpected"])
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(executeRequest).not.toHaveBeenCalled();
  });
});
