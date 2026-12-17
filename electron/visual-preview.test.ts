// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import { expect, it, vi } from "vitest";
import { pngFixture } from "./fixtures/raster-image";
import type { HostMetadata } from "./shared";
import { VisualPreviews } from "./visual-preview";

const id = "41117e91-b45a-489a-8310-2208e31823a9";
const png = Buffer.from(pngFixture(4, 3, (x, y) => [x, y, 0, 255]).buffer);
const frame = {
  isEmpty: () => false,
  getSize: () => ({ width: 4, height: 3 }),
  toPNG: () => png,
};
class PreviewWindow extends EventEmitter {
  constructor(readonly options: BrowserWindowConstructorOptions) {
    super();
  }
  setContentSize = vi.fn();
  closed = false;
  url = "";
  muted = false;
  isDestroyed = () => this.closed;
  destroy() {
    this.closed = true;
    this.emit("closed");
  }
  webContents = Object.assign(new EventEmitter(), {
    id: 27,
    getURL: () => this.url,
    setAudioMuted: (value: boolean) => {
      this.muted = value;
    },
    enableDeviceEmulation: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    executeJavaScriptInIsolatedWorld: async () => true,
    capturePage: vi.fn(async () => frame),
    loadURL: async (url: string) => {
      expect(this.muted).toBe(true);
      this.url = url;
      this.webContents.emit("did-start-navigation", { isMainFrame: true, url });
      this.webContents.emit("did-navigate", {}, url);
    },
  });
}
function setup(devOrigin?: string, configure?: (win: PreviewWindow) => void) {
  const windows: PreviewWindow[] = [];
  const dispose = vi.fn(),
    unregister = vi.fn();
  const manager = new VisualPreviews({
    root: "/app",
    devOrigin,
    metadata: (label) => ({ label }) as HostMetadata,
    register: vi.fn(),
    dispose,
    unregister,
    create: (options) => {
      const win = new PreviewWindow(options);
      win.webContents.id += windows.length;
      configure?.(win);
      windows.push(win);
      return win as unknown as BrowserWindow;
    },
  });
  return { manager, windows, dispose, unregister };
}

it("keeps a muted, fixed-size viewport private to the requesting document", async () => {
  const { manager, windows, dispose } = setup();
  await expect(manager.open(1, id + "&url=/", 4, 3)).rejects.toThrow();
  await expect(manager.open(1, id, 8192, 8192)).rejects.toThrow();
  await manager.open(1, id, 4, 3);
  const [win] = windows;
  expect(win.url).toBe(`aiohub://app/visual-preview.html?id=${id}`);
  expect(win.options).toMatchObject({
    width: 4,
    height: 3,
    show: false,
    webPreferences: {
      backgroundThrottling: false,
      offscreen: { deviceScaleFactor: 1 },
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
    },
  });
  await expect(manager.open(2, id, 4, 3)).rejects.toThrow();
  await expect(manager.capture(2, id)).rejects.toThrow();
  expect(() => manager.close(2, id)).toThrow();
  expect(await manager.capture(1, id)).toBe(
    `data:image/png;base64,${png.toString("base64")}`
  );
  manager.close(1, id);
  manager.close(1, id);
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(win.closed).toBe(true);
});

it("allows the fixed dev shell to read and diagnose a canvas, not launch desktop actions", async () => {
  const { manager, windows } = setup("http://127.0.0.1:1430");
  await manager.open(1, id, 4, 3);
  const [win] = windows;
  const contents = (win as unknown as BrowserWindow).webContents;
  const url = `http://127.0.0.1:1430/visual-preview.html?id=${id}`;
  expect(win.url).toBe(url);
  const call = (method: string, name?: string) =>
    manager.documentFor(contents, url, "background.call", {
      method,
      payload: { toolId: "web-canvas", method: name },
    });
  expect(call("tools.query", "canvas_file_state")).toBeDefined();
  expect(call("tools.submit", "begin_canvas_preview")).toBeDefined();
  expect(call("tools.submit", "report_canvas_runtime_error")).toBeDefined();
  expect(call("tools.getTask")).toBeDefined();
  expect(call("tools.submit", "write_canvas_file")).toBeUndefined();
  expect(
    manager.documentFor(contents, url, "canvas-preview.create")
  ).toBeDefined();
  expect(manager.documentFor(contents, url, "window.create")).toBeUndefined();
  expect(
    manager.documentFor(contents, url + "#elsewhere", "canvas-preview.create")
  ).toBeUndefined();
  win.webContents.emit("did-start-navigation", {
    isMainFrame: false,
    url: "aiohub://canvas-preview/",
  });
  expect(win.closed).toBe(false);
  win.webContents.emit("did-start-navigation", { isMainFrame: true, url });
  expect(win.closed).toBe(true);
  expect(call("tools.query", "canvas_file_state")).toBeUndefined();
});

it("drops pending copies on owner exit even if a replacement uses the same id", async () => {
  const { manager, windows, unregister } = setup();
  await manager.open(1, id, 4, 3);
  const [win] = windows;
  let finish!: (image: typeof frame) => void;
  const copying = new Promise<void>((started) => {
    win.webContents.capturePage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
          started();
        })
    );
  });
  const result = manager.capture(1, id);
  await copying;
  manager.disposeOwner(1);
  await manager.open(2, id, 4, 3);
  await expect(result).rejects.toThrow();
  finish(frame);
  expect(unregister).toHaveBeenCalledWith(win.webContents.id);
  expect(await manager.capture(2, id)).toMatch(/^data:image\/png;base64,/);
  manager.shutdown();
  expect(windows.every((w) => w.closed)).toBe(true);
});

it("releases the document on load failure and on truncated captures", async () => {
  const { manager, windows, dispose } = setup(undefined, (win) => {
    if (win.webContents.id === 27)
      win.webContents.loadURL = async () => {
        throw Error("load failed");
      };
  });
  await expect(manager.open(1, id, 4, 3)).rejects.toThrow("load failed");
  await manager.open(1, id, 4, 4);
  await expect(manager.capture(1, id)).rejects.toThrow();
  expect(windows.every((win) => win.closed)).toBe(true);
  expect(dispose).toHaveBeenCalledTimes(2);
});
