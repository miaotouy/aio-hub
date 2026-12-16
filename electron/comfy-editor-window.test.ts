// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import type { BrowserWindowConstructorOptions } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { ComfyEditorWindows } from "./comfy-editor-window";
import { HostShutdown } from "./host-shutdown";

const { answer, partition, load } = vi.hoisted(() => ({
  answer: vi.fn(() => 0),
  partition: vi.fn((_key: string) => ({
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setProxy: vi.fn(async () => {}),
  })),
  load: vi.fn(async (_url: string) => {}),
}));
vi.mock("electron", () => ({
  get BrowserWindow() {
    return FakeWindow;
  },
  session: { fromPartition: partition },
  dialog: { showMessageBoxSync: answer },
}));

const windows: FakeWindow[] = [];
class FakeWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn(),
  });
  destroyed = false;
  dirty = false;
  title: string;
  constructor(readonly options: BrowserWindowConstructorOptions) {
    super();
    this.title = options.title!;
    windows.push(this);
  }
  setTitle(title: string) {
    this.title = title;
  }
  getTitle = () => this.title;
  loadURL = vi.fn((url: string) => load(url));
  focus = vi.fn();
  restore = vi.fn();
  show = vi.fn();
  isMinimized = () => true;
  isDestroyed = () => this.destroyed;
  setMenuBarVisibility = vi.fn();
  close = vi.fn(() => {
    if (this.dirty) {
      const veto = new Event("will-prevent-unload", { cancelable: true });
      this.webContents.emit(veto.type, veto);
      if (!veto.defaultPrevented) return;
    }
    this.destroyed = true;
    this.emit("closed");
  });
}
const local = {
  connectionId: "local-1",
  name: "本机",
  url: "http://localhost:8188/",
};
afterEach(() => {
  windows.length = 0;
  vi.clearAllMocks();
});

it("focuses concurrent and renamed targets without reloading, retaining old canvases after edits", async () => {
  const editors = new ComfyEditorWindows();
  await Promise.all([
    editors.open(local),
    editors.open({ ...local, url: "HTTP://LOCALHOST:8188" }),
  ]);
  const first = windows[0];
  await editors.open({ ...local, url: "https://example.com/sub/ui/" });
  await editors.open({ ...local, connectionId: "local-2" });
  expect(windows).toHaveLength(3);
  expect(windows[1].loadURL).toHaveBeenCalledWith(
    "https://example.com/sub/ui/"
  );
  expect(new Set(partition.mock.calls.map(([key]) => key)).size).toBe(3);
  expect(first.destroyed).toBe(false);
  first.focus.mockClear();
  first.restore.mockClear();
  await editors.open({ ...local, name: "改名" });
  expect(first.title).toContain("改名");
  expect(first.focus).toHaveBeenCalledOnce();
  expect(first.restore).toHaveBeenCalledOnce();
  expect(first.loadURL.mock.calls).toEqual([[local.url]]);
});

it("keeps external pages unprivileged and allows ordinary HTTP(S) login redirects", async () => {
  const editors = new ComfyEditorWindows();
  for (const url of [
    "file:///private",
    "mailto:a@example.com",
    "https://user:pass@example.com/",
  ])
    await expect(editors.open({ ...local, url })).rejects.toThrow();
  await expect(editors.open({ ...local, connectionId: " " })).rejects.toThrow();
  expect(windows).toHaveLength(0);
  await editors.open(local);
  const win = windows[0];
  const isolated = partition.mock.results[0].value;
  const prefs = win.options.webPreferences!;
  expect(prefs.session).toBe(isolated);
  expect(prefs).toMatchObject({
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webviewTag: false,
  });
  expect(prefs.preload).toBeUndefined();
  const grant = vi.fn();
  isolated.setPermissionRequestHandler.mock.calls[0][0](null, "media", grant);
  expect(grant).toHaveBeenCalledWith(false);
  expect(isolated.setPermissionCheckHandler.mock.calls[0][0]()).toBe(false);
  expect(win.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({
    action: "deny",
  });
  for (const event of ["will-redirect", "will-navigate"]) {
    const preventDefault = vi.fn();
    win.webContents.emit(event, {
      url: "https://example.com/login?next=/ui",
      preventDefault,
    });
    expect(preventDefault).not.toHaveBeenCalled();
    win.webContents.emit(event, { url: "aiohub://app/", preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
  }
});

it("releases an unreachable editor so the next click retries the load", async () => {
  const editors = new ComfyEditorWindows();
  load.mockRejectedValueOnce(Error("offline"));
  await expect(editors.open(local)).rejects.toThrow("offline");
  expect(windows[0].destroyed).toBe(true);
  await editors.open(local);
  expect(windows[1].loadURL).toHaveBeenCalledWith(local.url);
});

it("honors a page veto on manual close, then releases the window on confirmed leave", async () => {
  const editors = new ComfyEditorWindows();
  await editors.open(local);
  const win = windows[0];
  win.dirty = true;
  win.close();
  expect(win.destroyed).toBe(false);
  await editors.open(local);
  expect(win.loadURL).toHaveBeenCalledOnce();
  answer.mockReturnValueOnce(1);
  win.close();
  expect(win.destroyed).toBe(true);
  await editors.open(local);
  expect(windows).toHaveLength(2);
});

it("cancels a shared quit before draining services and waits for actual closure on retry", async () => {
  const editors = new ComfyEditorWindows();
  await editors.open(local);
  await editors.open({ ...local, connectionId: "second" });
  const [dirty, clean] = windows;
  dirty.dirty = true;
  const actions = {
    snapshot: vi.fn(),
    stop: vi.fn(() => []),
    report: vi.fn(),
    exit: vi.fn(),
  };
  const host = new HostShutdown(actions);
  const quit = () => host.request(0, () => editors.closeAll());
  await Promise.all([quit(), quit()]);
  expect(answer).toHaveBeenCalledOnce();
  expect(host.started).toBe(false);
  expect(actions.snapshot).not.toHaveBeenCalled();
  expect(actions.stop).not.toHaveBeenCalled();
  expect(actions.exit).not.toHaveBeenCalled();
  expect(clean.close).not.toHaveBeenCalled();
  answer.mockReturnValueOnce(1);
  clean.close.mockImplementationOnce(() => {});
  const retry = quit();
  await vi.waitFor(() => expect(clean.close).toHaveBeenCalledOnce());
  expect(dirty.destroyed).toBe(true);
  expect(actions.stop).not.toHaveBeenCalled();
  clean.emit("closed");
  await retry;
  expect(actions.stop).toHaveBeenCalledOnce();
  expect(actions.exit).toHaveBeenCalledWith(0);
  expect(answer).toHaveBeenCalledTimes(2);
});
