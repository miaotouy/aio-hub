// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  windows: [] as any[],
  partition: vi.fn(),
  permissions: vi.fn(),
  check: vi.fn(),
}));
vi.mock("electron", () => ({
  session: {
    fromPartition: (partition: string) => {
      host.partition(partition);
      return {
        setPermissionRequestHandler: host.permissions,
        setPermissionCheckHandler: host.check,
        setProxy: async () => {},
      };
    },
  },
  BrowserWindow: class extends EventEmitter {
    options: unknown;
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn(),
    });
    loadURL = vi.fn(async () => {});
    focus = vi.fn();
    show = vi.fn();
    restore = vi.fn();
    isMinimized = () => true;
    isDestroyed = () => this.destroyed;
    setMenuBarVisibility = vi.fn();
    constructor(options: unknown) {
      super();
      this.options = options;
      host.windows.push(this);
    }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
  },
}));
import { VcpAdminWindow } from "./vcp-admin-window";

const panel = new VcpAdminWindow();
afterEach(() => {
  panel.shutdown();
  host.windows.length = 0;
  vi.clearAllMocks();
});

it("loads and reuses an application window, restoring it when minimized", async () => {
  await panel.open("http://127.0.0.1:6506/AdminPanel/");
  const win = host.windows[0];
  await panel.open("http://127.0.0.1:49321/one-use-login");
  expect(host.windows).toHaveLength(1);
  expect(win.loadURL.mock.calls).toEqual([
    ["http://127.0.0.1:6506/AdminPanel/"],
    ["http://127.0.0.1:49321/one-use-login"],
  ]);
  expect(win.restore).toHaveBeenCalledTimes(2);
  win.destroy();
  await panel.open("https://vcp.example/AdminPanel/");
  expect(host.windows).toHaveLength(2);
});

it("isolates VCP from application capabilities and blocks privileged navigation", async () => {
  await panel.open("http://127.0.0.1:6506/AdminPanel/");
  const win = host.windows[0];
  expect(host.partition).toHaveBeenCalledWith("persist:vcp-admin-panel");
  expect(win.options.webPreferences).toMatchObject({
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webviewTag: false,
  });
  expect(win.options.webPreferences.preload).toBeUndefined();
  const grant = vi.fn();
  host.permissions.mock.calls[0][0](null, "media", grant);
  expect(grant).toHaveBeenCalledWith(false);
  expect(win.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({
    action: "deny",
  });
  for (const event of ["will-navigate", "will-redirect"]) {
    const blocked = { preventDefault: vi.fn() };
    win.webContents.emit(event, blocked, "file:///private.txt");
    expect(blocked.preventDefault).toHaveBeenCalledOnce();
    const allowed = { preventDefault: vi.fn() };
    win.webContents.emit(
      event,
      allowed,
      "http://127.0.0.1:6506/AdminPanel/dashboard"
    );
    expect(allowed.preventDefault).not.toHaveBeenCalled();
  }
});

it("rejects unsafe initial addresses before creating a window", async () => {
  for (const url of [
    "file:///private.txt",
    "javascript:alert(1)",
    "https://user:password@example.com/",
  ])
    await expect(panel.open(url)).rejects.toThrow();
  expect(host.windows).toHaveLength(0);
});
