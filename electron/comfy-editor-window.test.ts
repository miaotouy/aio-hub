// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  WebContents,
} from "electron";
import { JSDOM } from "jsdom";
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
    getURL: vi.fn(() => ""),
    isDestroyed: () => this.destroyed,
    isLoadingMainFrame: () => false,
    mainFrame: {
      executeJavaScript: vi.fn<(script: string) => Promise<unknown>>(),
    },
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
  loadURL = vi.fn((url: string) => {
    this.webContents.getURL.mockReturnValue(url);
    return load(url);
  });
  popup(url: string) {
    const handler = this.webContents.setWindowOpenHandler.mock.calls[0][0];
    return handler({ url });
  }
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
function createHost() {
  const main = {
    webContents: { id: 42, isDestroyed: () => false },
    isDestroyed: () => false,
    isMinimized: () => true,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  } as unknown as BrowserWindow;
  const publish = vi.fn();
  const editors = new ComfyEditorWindows(() => main, publish);
  return { editors, main, publish };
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
  const { editors } = createHost();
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
  const { editors } = createHost();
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
  expect(win.popup("https://example.com/")).toEqual({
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

it("requires the main document, an open matching connection and a compatible entry", async () => {
  const { editors, main, publish } = createHost();
  await expect(
    editors.enablePublish(main.webContents, local)
  ).rejects.toThrow();
  await editors.open(local);
  const [win] = windows;
  const { getURL, mainFrame } = win.webContents;
  await expect(
    editors.enablePublish({ id: 43 } as WebContents, local)
  ).rejects.toThrow();
  for (const target of [
    { ...local, connectionId: "other" },
    { ...local, url: "http://localhost:8189/" },
  ])
    await expect(
      editors.enablePublish(main.webContents, target)
    ).rejects.toThrow();
  for (const url of [
    "https://localhost:8188/",
    local.url + "login",
    local.url + "?next=ui",
    local.url + "#login",
  ]) {
    getURL.mockReturnValue(url);
    await expect(
      editors.enablePublish(main.webContents, local)
    ).rejects.toThrow();
  }
  expect(mainFrame.executeJavaScript).not.toHaveBeenCalled();
  getURL.mockReturnValue(local.url);
  mainFrame.executeJavaScript.mockResolvedValueOnce(false);
  await expect(
    editors.enablePublish(main.webContents, local)
  ).rejects.toThrow();
  expect(publish).not.toHaveBeenCalled();
});

// Run the host's actual serialized scripts in a separate page context.
function editorPage(win: FakeWindow, url: string) {
  const { window } = new JSDOM("", { url, runScripts: "outside-only" });
  const graphs = { workflow: { nodes: [] }, output: { 1: {} } };
  const open = vi.fn((_url: string) => null);
  Object.assign(window, {
    TextEncoder,
    open,
    app: { graph: {}, graphToPrompt: async () => graphs },
  });
  win.webContents.getURL.mockReturnValue(url);
  const execute = win.webContents.mainFrame.executeJavaScript;
  execute.mockImplementation(async (script) => window.eval(script));
  async function publishSignal() {
    window.document
      .getElementById("aio-comfy-publisher")!
      .shadowRoot!.querySelector("button")!
      .click();
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    return open.mock.calls[0][0];
  }
  return { window, graphs, publishSignal, execute, open };
}

it("delivers an image only to the original LoadImage widget and drops cancelled, changed or reloaded requests", async () => {
  const { editors, main, publish } = createHost();
  await editors.open(local);
  const [win] = windows;
  const { window, open } = editorPage(win, local.url);
  const widget = {
    name: "image",
    value: "old.png",
    options: { values: ["old.png"] },
    callback: vi.fn(),
  };
  const node = { type: "LoadImage", id: 4, widgets: [widget] };
  const canvas = { selected_nodes: {} };
  Object.assign(Reflect.get(window, "app"), {
    canvas,
    graph: { getNodeById: () => node },
  });
  try {
    await editors.enablePublish(main.webContents, local);
    const pick = window.document
      .getElementById("aio-comfy-publisher")!
      .shadowRoot!.querySelectorAll("button")[1];
    pick.click();
    expect(open).not.toHaveBeenCalled();
    const start = async () => {
      canvas.selected_nodes = { 4: node };
      pick.click();
      win.popup(open.mock.calls.at(-1)![0]);
      await new Promise((resolve) => setImmediate(resolve));
      const [owner, event, request] = publish.mock.calls.at(-1)!;
      expect([owner, event]).toEqual([42, "comfyui:pick-image"]);
      return request;
    };
    const cancelled = await start();
    expect(await editors.editorImage(main.webContents, cancelled, "")).toBe(
      true
    );
    const request = await start();
    expect(
      await editors.editorImage(main.webContents, cancelled, "wrong.png")
    ).toBe(false);
    expect(await editors.editorImage(main.webContents, request, null)).toBe(
      true
    );
    expect(widget.value).toBe("old.png");
    canvas.selected_nodes = {};
    const file = `aiohub/artist's "input".png`;
    expect(await editors.editorImage(main.webContents, request, file)).toBe(
      true
    );
    expect(widget.value).toBe(file);
    expect(widget.options.values).toContain(file);
    expect(widget.callback).toHaveBeenCalledWith(file);
    const edited = await start();
    widget.value = "manual.png";
    expect(
      await editors.editorImage(main.webContents, edited, "late.png")
    ).toBe(false);
    const stale = await start();
    win.webContents.emit("did-navigate");
    expect(await editors.editorImage(main.webContents, stale, "late.png")).toBe(
      false
    );
    expect(widget.value).toBe("manual.png");
  } finally {
    window.close();
  }
});

it("reports only successful queue receipts from the enabled document and restores the native queue on close", async () => {
  const { editors, main, publish } = createHost();
  await editors.open(local);
  const [win] = windows;
  const { window, open } = editorPage(win, local.url);
  const reply = { prompt_id: "own-job" };
  const original = vi
    .fn()
    .mockRejectedValueOnce(new Error("invalid"))
    .mockResolvedValue(reply);
  const api = { clientId: "editor", queuePrompt: original };
  Reflect.get(window, "app").api = api;
  try {
    await editors.enablePublish(main.webContents, {
      ...local,
      apiBaseUrl: "http://localhost:8188/api",
    });
    const bar = window.document.getElementById(
      "aio-comfy-publisher"
    )!.shadowRoot!;
    const collect = bar.querySelectorAll("button")[2];
    await expect(api.queuePrompt()).rejects.toThrow("invalid");
    collect.click();
    expect(open).not.toHaveBeenCalled();
    expect(await api.queuePrompt(0, { output: {} })).toBe(reply);
    api.clientId = "reconnected";
    collect.click();
    win.popup(open.mock.calls[0][0]);
    await new Promise((resolve) => setImmediate(resolve));
    const [owner, name, payload] = publish.mock.calls[0];
    expect([owner, name, payload.sourceApiBaseUrl]).toEqual([
      42,
      "comfyui:outputs",
      "http://localhost:8188/api",
    ]);
    expect(JSON.parse(payload.content)).toEqual([
      { promptId: "own-job", clientId: "editor", created: expect.any(Number) },
    ]);
    bar.querySelectorAll("button")[3].click();
    expect(api.queuePrompt).toBe(original);
  } finally {
    window.close();
  }
});

it("denies popups and hands one snapshot from the authorized editor only to main", async () => {
  const { editors, main, publish } = createHost();
  const target = { ...local, url: "HTTPS://EXAMPLE.COM:443/sub/ui/" };
  await editors.open(target);
  await editors.open({ ...target, connectionId: "other" });
  const [win, other] = windows;
  const { window, graphs, publishSignal, execute } = editorPage(
    win,
    "https://example.com/sub/ui"
  );
  try {
    win.focus.mockClear();
    await editors.enablePublish(main.webContents, target);
    expect(win.focus).toHaveBeenCalledOnce();
    const signal = await publishSignal();
    expect(other.popup(signal)).toEqual({ action: "deny" });
    expect(
      other.webContents.mainFrame.executeJavaScript
    ).not.toHaveBeenCalled();
    execute.mockClear();
    expect(win.popup(signal + "?other")).toEqual({ action: "deny" });
    expect(execute).not.toHaveBeenCalled();
    expect(win.popup(signal)).toEqual({ action: "deny" });
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    expect(publish).toHaveBeenCalledWith(
      main.webContents.id,
      "comfyui:publish",
      {
        connectionId: local.connectionId,
        editorUrl: "https://example.com/sub/ui/",
        content: JSON.stringify(graphs),
      }
    );
    expect(main.restore).toHaveBeenCalledOnce();
    expect(main.focus).toHaveBeenCalledOnce();
    win.popup(signal);
    await new Promise((resolve) => setImmediate(resolve));
    expect(publish).toHaveBeenCalledOnce();
    win.webContents.emit(
      "did-navigate-in-page",
      {},
      target.url + "#login",
      true
    );
    win.webContents.emit("did-navigate-in-page", {}, target.url, true);
    execute.mockClear();
    win.popup(signal);
    expect(execute).not.toHaveBeenCalled();
  } finally {
    window.close();
  }
});

it("rejects invalid snapshots and drops grants across page changes, including an in-flight reload", async () => {
  const { editors, main, publish } = createHost();
  await editors.open(local);
  const [win] = windows;
  const { window, execute, publishSignal } = editorPage(win, local.url);
  try {
    await editors.enablePublish(main.webContents, local);
    const signal = await publishSignal();
    for (const value of [null, "", {}, "图".repeat(1_400_000)]) {
      execute.mockResolvedValueOnce(value);
      win.popup(signal);
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect(publish).not.toHaveBeenCalled();
    execute.mockClear();
    win.webContents.getURL.mockReturnValue(local.url + "login");
    win.popup(signal);
    win.webContents.getURL.mockReturnValue(local.url);
    expect(execute).not.toHaveBeenCalled();
    execute.mockResolvedValueOnce("{}");
    win.popup(signal);
    expect(execute).toHaveBeenCalledOnce();
    win.webContents.emit("did-navigate", {}, local.url);
    win.popup(signal);
    await new Promise((resolve) => setImmediate(resolve));
    expect(execute).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
    expect(main.focus).not.toHaveBeenCalled();
  } finally {
    window.close();
  }
});

it("releases an unreachable editor so the next click retries the load", async () => {
  const { editors } = createHost();
  load.mockRejectedValueOnce(Error("offline"));
  await expect(editors.open(local)).rejects.toThrow("offline");
  expect(windows[0].destroyed).toBe(true);
  await editors.open(local);
  expect(windows[1].loadURL).toHaveBeenCalledWith(local.url);
});

it("honors a page veto on manual close, then releases the window on confirmed leave", async () => {
  const { editors } = createHost();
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
  const { editors } = createHost();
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
