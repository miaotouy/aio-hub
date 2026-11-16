// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import type { BrowserWindow, WebContentsView, WebPreferences } from "electron";
import { beforeEach, expect, it, vi } from "vitest";
import { ManagedWebviews } from "./managed-webviews";
let serial = 0;
class Contents extends EventEmitter {
  id = ++serial;
  destroyed = false;
  session = {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setProxy: vi.fn(async () => {}),
    clearCache: vi.fn(async () => {}),
    clearStorageData: vi.fn(async () => {}),
  };
  loadURL = vi.fn(async (_url: string, _options?: unknown) => {});
  getZoomFactor = () => 1;
  setWindowOpenHandler = vi.fn();
  focus = vi.fn();
  setZoomFactor = vi.fn();
  send = vi.fn();
  isDestroyed() {
    return this.destroyed;
  }
  close() {
    this.destroyed = true;
    this.emit("destroyed");
  }
}
class View {
  webContents = new Contents();
  bounds = { x: 0, y: 0, width: 800, height: 600 };
  setBounds(value: typeof this.bounds) {
    this.bounds = { ...value };
  }
  getBounds() {
    return { ...this.bounds };
  }
  setVisible = vi.fn();
  setBackgroundColor = vi.fn();
}
class Window extends EventEmitter {
  root = new View();
  webContents = this.root.webContents;
  width = 800;
  height = 600;
  destroyed = false;
  children = new Set<View>([this.root]);
  contentView = {
    addChildView: (view: View) => this.children.add(view),
    removeChildView: (view: View) => this.children.delete(view),
  };
  getContentSize() {
    return [this.width, this.height];
  }
  isDestroyed() {
    return this.destroyed;
  }
  close() {
    this.destroyed = true;
    this.emit("closed");
  }
}
let manager: ManagedWebviews,
  main: Window,
  second: Window,
  created: View[],
  preferences: WebPreferences[];
let host: ConstructorParameters<typeof ManagedWebviews>[0];
const options = { url: "/color-picker", x: 10, y: 20, width: 300, height: 200 };
beforeEach(() => {
  main = new Window();
  second = new Window();
  created = [];
  preferences = [];
  host = {
    windows: new Map([
      ["main", main as unknown as BrowserWindow],
      ["second", second as unknown as BrowserWindow],
    ]),
    devOrigin: "http://127.0.0.1:1430",
    root: "/app",
    metadata: (label, windowLabel) => ({
      label: windowLabel,
      webviewLabel: label,
    }),
    create: (value) => {
      preferences.push(value);
      const view = new View();
      created.push(view);
      return view as unknown as WebContentsView;
    },
    sessionFromPath: vi.fn(
      () => new Contents().session as unknown as Electron.Session
    ),
    register: vi.fn(),
    unregister: vi.fn(),
    dispose: vi.fn(),
    publish: vi.fn(),
    scale: () => 2,
  };
  manager = new ManagedWebviews(host);
});
it("creates an embedded application view, includes it beside root views and keeps logical bounds with physical API results", async () => {
  expect(
    await manager.create(main.webContents.id, "main", "child", options)
  ).toEqual({ label: "child", windowLabel: "main" });
  expect(main.children.has(created[0])).toBe(true);
  expect(manager.all()).toEqual([
    { label: "main", windowLabel: "main" },
    { label: "second", windowLabel: "second" },
    { label: "child", windowLabel: "main" },
  ]);
  expect(manager.documents()[0].contents.id).toBe(created[0].webContents.id);
  expect(preferences[0]).toMatchObject({
    sandbox: true,
    nodeIntegration: false,
    contextIsolation: true,
    preload: expect.stringContaining("preload.cjs"),
  });
  expect(await manager.call("child", "position")).toEqual({ x: 20, y: 40 });
  expect(await manager.call("child", "size")).toEqual({
    width: 600,
    height: 400,
  });
  await manager.call("child", "setSize", {
    type: "Physical",
    width: 800,
    height: 500,
  });
  await manager.call("child", "setPosition", { type: "Logical", x: 30, y: 40 });
  expect(created[0].bounds).toEqual({ x: 30, y: 40, width: 400, height: 250 });
  manager.close("child");
  expect(main.children.has(created[0])).toBe(false);
  expect(created[0].webContents.isDestroyed()).toBe(true);
  expect(host.unregister).toHaveBeenCalledWith(created[0].webContents.id);
});
it("proportionally autoresizes, reparents without adding a window and releases on the new parent closing", async () => {
  await manager.create(main.webContents.id, "main", "child", options);
  await manager.call("child", "setAutoResize", true);
  main.width = 1600;
  main.height = 1200;
  main.emit("resize");
  expect(created[0].bounds).toEqual({ x: 20, y: 40, width: 600, height: 400 });
  await manager.call("child", "reparent", "second");
  manager.disposeOwner(main.webContents.id);
  expect(manager.all()).toContainEqual({
    label: "child",
    windowLabel: "second",
  });
  expect(main.children.has(created[0])).toBe(false);
  expect(second.children.has(created[0])).toBe(true);
  second.close();
  expect(created[0].webContents.destroyed).toBe(true);
  expect(main.listenerCount("resize")).toBe(0);
});
it("isolates external pages from preload, application documents and permissions, and blocks privileged navigation", async () => {
  await manager.create(main.webContents.id, "main", "external", {
    ...options,
    url: "https://example.com",
    incognito: true,
    proxyUrl: "http://127.0.0.1:8080",
    userAgent: "fixture",
  });
  expect(preferences[0].preload).toBeUndefined();
  expect(preferences[0].partition).toMatch(/^aiohub-child-/);
  expect(manager.documents()).toEqual([]);
  await manager.create(main.webContents.id, "main", "socks", {
    ...options,
    url: "https://example.com",
    proxyUrl: "socks5://127.0.0.1:1080",
  });
  expect(created[1].webContents.session.setProxy).toHaveBeenCalledWith({
    mode: "fixed_servers",
    proxyRules: "socks5://127.0.0.1:1080",
  });
  const contents = created[0].webContents;
  expect(contents.session.setProxy).toHaveBeenCalledWith({
    mode: "fixed_servers",
    proxyRules: "http://127.0.0.1:8080",
  });
  const permission = vi.fn();
  contents.session.setPermissionRequestHandler.mock.calls[0][0](
    null,
    "media",
    permission
  );
  expect(permission).toHaveBeenCalledWith(false);
  for (const destination of [
    "javascript:alert(1)",
    "file:///private",
    "http://127.0.0.1:1430/settings",
  ]) {
    const preventDefault = vi.fn();
    contents.emit("will-navigate", { preventDefault }, destination);
    expect(preventDefault).toHaveBeenCalledOnce();
  }
  const event = { preventDefault: vi.fn() };
  contents.emit("will-navigate", event, "https://example.net/page");
  expect(event.preventDefault).not.toHaveBeenCalled();
});
it("rejects duplicate labels and rolls back a failed load without orphaned view or resource grants", async () => {
  await expect(manager.create(1, "main", "main", options)).rejects.toThrow(
    "已存在"
  );
  const create = host.create;
  host.create = (value) => {
    const view = create(value) as unknown as View;
    view.webContents.loadURL.mockRejectedValueOnce(new Error("load failed"));
    return view as unknown as WebContentsView;
  };
  await expect(
    manager.create(main.webContents.id, "main", "failed", options)
  ).rejects.toThrow("load failed");
  expect(manager.all()).not.toContainEqual(
    expect.objectContaining({ label: "failed" })
  );
  expect(main.children.size).toBe(1);
  expect(host.unregister).toHaveBeenCalledWith(created[0].webContents.id);
});
it("cancels a pending create when its creator page navigates and never revives it on late load", async () => {
  let finish!: () => void;
  const create = host.create;
  host.create = (value) => {
    const view = create(value) as unknown as View;
    view.webContents.loadURL.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    return view as unknown as WebContentsView;
  };
  const pending = manager.create(
    main.webContents.id,
    "main",
    "pending",
    options
  );
  manager.disposeOwner(main.webContents.id);
  finish();
  await expect(pending).rejects.toThrow("已取消");
  expect(created[0].webContents.destroyed).toBe(true);
  expect(manager.documents()).toEqual([]);
});
it("disposes page-owned work on real navigation but retains same-document navigation, visibility and zoom behavior", async () => {
  await manager.create(main.webContents.id, "main", "child", options);
  created[0].webContents.emit("did-start-navigation", {}, "/next", true, true);
  expect(host.dispose).not.toHaveBeenCalled();
  created[0].webContents.emit("did-start-navigation", {}, "/next", false, true);
  expect(host.dispose).toHaveBeenCalledWith(created[0].webContents.id);
  await manager.call("child", "hide");
  await manager.call("child", "show");
  await manager.call("child", "setZoom", 1.5);
  expect(created[0].setVisible.mock.calls).toEqual([[false], [true]]);
  expect(created[0].webContents.setZoomFactor).toHaveBeenCalledWith(1.5);
  manager.shutdown();
  expect(manager.documents()).toEqual([]);
});

it("applies requested background and keyboard zoom, and blocks zoom keys when disabled", async () => {
  await manager.create(main.webContents.id, "main", "zoom", {
    ...options,
    zoomHotkeysEnabled: true,
    backgroundColor: [10, 20, 30, 128],
  });
  const contents = created[0].webContents;
  const event = { preventDefault: vi.fn() };
  contents.emit("before-input-event", event, {
    type: "keyDown",
    control: true,
    key: "=",
  });
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(contents.setZoomFactor).toHaveBeenCalledWith(1.2);
  expect(created[0].setBackgroundColor).toHaveBeenCalledWith("#800a141e");
  await manager.create(main.webContents.id, "main", "fixed", options);
  created[1].webContents.emit("before-input-event", event, {
    type: "keyDown",
    meta: true,
    key: "-",
  });
  expect(created[1].webContents.setZoomFactor).not.toHaveBeenCalled();
  await expect(
    manager.create(main.webContents.id, "main", "unsupported", {
      ...options,
      acceptFirstMouse: true,
    })
  ).rejects.toMatchObject({ code: "WEBVIEW_OPTION_UNAVAILABLE" });
});

it("uses an explicit external data directory and gives incognito recreations fresh sessions", async () => {
  await manager.create(main.webContents.id, "main", "stored", {
    ...options,
    url: "https://example.com",
    dataDirectory: process.cwd(),
  });
  expect(host.sessionFromPath).toHaveBeenCalledWith(process.cwd());
  expect(preferences[0].session).toBeDefined();
  expect(preferences[0].partition).toBeUndefined();
  const privateOptions = {
    ...options,
    url: "https://example.com",
    incognito: true,
  };
  await manager.create(main.webContents.id, "main", "private", privateOptions);
  manager.close("private");
  await manager.create(main.webContents.id, "main", "private", privateOptions);
  expect(preferences[1].partition).not.toEqual(preferences[2].partition);
});

it("reports the primary view bounds while reserving independent layout for child views", async () => {
  expect(await manager.call("main", "size")).toEqual({
    width: 1600,
    height: 1200,
  });
  expect(await manager.call("main", "position")).toEqual({ x: 0, y: 0 });
  await expect(
    manager.call("main", "setSize", {
      type: "Logical",
      width: 100,
      height: 100,
    })
  ).rejects.toMatchObject({ code: "WEBVIEW_ROOT_LAYOUT_MANAGED" });
  expect(main.getContentSize()).toEqual([800, 600]);
});

it("keeps sibling paint order on layout changes and starts proportional resize from the current parent bounds", async () => {
  await manager.create(main.webContents.id, "main", "first", options);
  await manager.create(main.webContents.id, "main", "second-child", options);
  await manager.call("first", "setSize", {
    type: "Logical",
    width: 500,
    height: 250,
  });
  expect([...main.children]).toEqual([main.root, created[0], created[1]]);
  main.width = 1600;
  main.height = 1200;
  await manager.call("first", "setAutoResize", true);
  main.width = 3200;
  main.height = 2400;
  main.emit("resize");
  expect(created[0].bounds).toEqual({ x: 20, y: 40, width: 1000, height: 500 });
});
