// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { BrowserWindow, WebContentsView, WebPreferences } from "electron";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { isTrustedDocument } from "./security";
import { windowBackgroundColor } from "./window-color";
export interface ViewDocument {
  label: string;
  windowLabel: string;
  window: BrowserWindow;
  contents: Electron.WebContents;
}
interface Entry extends ViewDocument {
  view: WebContentsView;
  owner: number;
  local: boolean;
  destroyed: boolean;
  autoResize: boolean;
  ratios: number[];
  resize: () => void;
  closed: () => void;
}
interface Host {
  windows: Map<string, BrowserWindow>;
  devOrigin?: string;
  root: string;
  metadata(label: string, windowLabel: string): Record<string, unknown>;
  create(preferences: WebPreferences): WebContentsView;
  register(document: ViewDocument, token: string): void;
  dispose(owner: number): void;
  unregister(owner: number): void;
  publish(event: string, payload: unknown, label: string): void;
  scale(window: BrowserWindow): number;
  sessionFromPath(directory: string): Electron.Session;
}
const supported = new Set([
  "url",
  "x",
  "y",
  "width",
  "height",
  "transparent",
  "focus",
  "dragDropEnabled",
  "userAgent",
  "incognito",
  "proxyUrl",
  "devtools",
  "zoomHotkeysEnabled",
  "backgroundColor",
  "dataDirectory",
]);
function dimension(value: unknown, minimum: number) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < minimum ||
    Math.abs(value) > 100000
  )
    throw new Error("子视图位置或尺寸无效");
  return Math.round(value);
}
/** Child views occupy a parent contentView, with a document identity distinct from its native window. */
export class ManagedWebviews {
  private entries = new Map<string, Entry>();
  constructor(private host: Host) {}
  documents(): ViewDocument[] {
    return [...this.entries.values()].filter(
      (entry) => entry.local && !entry.destroyed
    );
  }
  private descriptor(entry: ViewDocument) {
    return { label: entry.label, windowLabel: entry.windowLabel };
  }
  all() {
    return [
      ...[...this.host.windows]
        .filter(([, win]) => !win.isDestroyed())
        .map(([label]) => ({ label, windowLabel: label })),
      ...[...this.entries.values()].map((entry) => this.descriptor(entry)),
    ];
  }
  private attach(entry: Entry, windowLabel: string) {
    const parent = this.host.windows.get(windowLabel);
    if (!parent || parent.isDestroyed())
      throw new Error("父窗口已关闭：" + windowLabel);
    entry.window = parent;
    entry.windowLabel = windowLabel;
    this.rememberRatios(entry);
    entry.resize = () => {
      if (!entry.autoResize || entry.destroyed) return;
      const [w, h] = parent.getContentSize();
      const [x, y, width, height] = entry.ratios.map((ratio, i) =>
        Math.round(ratio * (i % 2 === 0 ? w : h))
      );
      entry.view.setBounds({
        x,
        y,
        width: Math.max(1, width),
        height: Math.max(1, height),
      });
    };
    entry.closed = () => this.close(entry.label);
    parent.contentView.addChildView(entry.view);
    parent.on("resize", entry.resize);
    parent.on("closed", entry.closed);
  }
  private rememberRatios(entry: Entry) {
    const [width, height] = entry.window.getContentSize();
    const bounds = entry.view.getBounds();
    entry.ratios = [
      bounds.x / Math.max(1, width),
      bounds.y / Math.max(1, height),
      bounds.width / Math.max(1, width),
      bounds.height / Math.max(1, height),
    ];
  }
  private detach(entry: Entry) {
    entry.window.removeListener("resize", entry.resize);
    entry.window.removeListener("closed", entry.closed);
    if (!entry.window.isDestroyed())
      entry.window.contentView.removeChildView(entry.view);
  }
  async create(
    owner: number,
    parentLabel: string,
    label: string,
    options: Record<string, unknown>
  ) {
    if (
      !/^[a-zA-Z0-9_:/-]{1,160}$/.test(label) ||
      this.entries.has(label) ||
      this.host.windows.has(label)
    )
      throw new Error("WebView 标识无效或已存在：" + label);
    const parent = this.host.windows.get(parentLabel);
    if (!parent || parent.isDestroyed())
      throw new Error("父窗口已关闭：" + parentLabel);
    for (const key of Object.keys(options))
      if (!supported.has(key) && options[key] !== undefined)
        throw Object.assign(new Error("当前子视图未提供此选项：" + key), {
          code: "WEBVIEW_OPTION_UNAVAILABLE",
        });
    const base = this.host.devOrigin ?? "aiohub://app";
    const url = new URL(
      typeof options.url === "string" ? options.url : "/",
      base + "/"
    );
    const local = isTrustedDocument(url.href, this.host.devOrigin);
    if (
      !local &&
      (!["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password)
    )
      throw new Error("子视图仅允许应用页面或 HTTP/HTTPS 页面");
    if (
      local &&
      (options.incognito || options.dataDirectory || options.proxyUrl)
    )
      throw new Error("应用子视图沿用应用存储与网络配置");
    const bounds = {
      x: dimension(options.x, -100000),
      y: dimension(options.y, -100000),
      width: dimension(options.width, 1),
      height: dimension(options.height, 1),
    };
    const token = randomUUID();
    const partitionKey = createHash("sha256")
      .update(label)
      .digest("hex")
      .slice(0, 24);
    let externalPreferences: WebPreferences = {};
    if (!local) {
      if (options.dataDirectory !== undefined) {
        if (
          typeof options.dataDirectory !== "string" ||
          !path.isAbsolute(options.dataDirectory) ||
          options.incognito
        )
          throw new Error("子视图持久存储需要绝对路径，且应关闭隐私模式");
        externalPreferences = {
          session: this.host.sessionFromPath(options.dataDirectory),
        };
      } else {
        externalPreferences = {
          partition: options.incognito
            ? "aiohub-child-" + token
            : "persist:aiohub-child-" + partitionKey,
        };
      }
    }
    const view = this.host.create({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      devTools: options.devtools !== false,
      ...(local
        ? {
            preload: path.join(this.host.root, "preload.cjs"),
            additionalArguments: [
              "--aio-bootstrap=" +
                encodeURIComponent(
                  JSON.stringify({
                    metadata: this.host.metadata(label, parentLabel),
                    assetToken: token,
                    dragDropEnabled: options.dragDropEnabled !== false,
                  })
                ),
            ],
          }
        : externalPreferences),
    });
    const entry: Entry = {
      label,
      windowLabel: parentLabel,
      window: parent,
      contents: view.webContents,
      view,
      owner,
      local,
      destroyed: false,
      autoResize: false,
      ratios: [],
      resize() {},
      closed() {},
    };
    this.entries.set(label, entry);
    try {
      view.setBounds(bounds);
      view.setBackgroundColor(
        options.backgroundColor === undefined
          ? options.transparent
            ? "#00000000"
            : "#191919"
          : windowBackgroundColor(options.backgroundColor)
      );
      this.attach(entry, parentLabel);
      if (local) this.host.register(entry, token);
      view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      view.webContents.on("before-input-event", (event, input) => {
        if (
          input.type !== "keyDown" ||
          !(input.control || input.meta) ||
          input.alt
        )
          return;
        const key = input.key;
        if (!["+", "=", "-", "0"].includes(key)) return;
        event.preventDefault();
        if (options.zoomHotkeysEnabled !== true) return;
        const zoom =
          key === "0"
            ? 1
            : view.webContents.getZoomFactor() + (key === "-" ? -0.2 : 0.2);
        view.webContents.setZoomFactor(
          Math.max(0.2, Math.min(10, Math.round(zoom * 10) / 10))
        );
      });
      const allowed = (destination: string) => {
        if (local) return isTrustedDocument(destination, this.host.devOrigin);
        try {
          const value = new URL(destination);
          return (
            ["http:", "https:"].includes(value.protocol) &&
            !value.username &&
            !value.password &&
            !isTrustedDocument(destination, this.host.devOrigin)
          );
        } catch {
          return false;
        }
      };
      view.webContents.on("will-navigate", (event, destination) => {
        if (!allowed(destination)) event.preventDefault();
      });
      view.webContents.on("will-redirect", (event, destination) => {
        if (!allowed(destination)) event.preventDefault();
      });
      view.webContents.on("will-attach-webview", (event) =>
        event.preventDefault()
      );
      view.webContents.on(
        "did-start-navigation",
        (_event, _url, inPlace, mainFrame) => {
          if (local && mainFrame && !inPlace)
            this.host.dispose(view.webContents.id);
        }
      );
      view.webContents.once("render-process-gone", () => this.close(label));
      view.webContents.once("destroyed", () => this.close(label));
      if (!local) {
        view.webContents.session.setPermissionRequestHandler(
          (_contents, _permission, callback) => callback(false)
        );
        view.webContents.session.setPermissionCheckHandler(() => false);
        if (options.proxyUrl === undefined)
          await view.webContents.session.setProxy({ mode: "direct" });
        else {
          const proxy = new URL(String(options.proxyUrl));
          if (
            !["http:", "socks5:"].includes(proxy.protocol) ||
            proxy.username ||
            proxy.password ||
            (proxy.pathname !== "" && proxy.pathname !== "/") ||
            !!proxy.search ||
            !!proxy.hash
          )
            throw new Error("子视图代理地址无效");
          await view.webContents.session.setProxy({
            mode: "fixed_servers",
            proxyRules: proxy.protocol + "//" + proxy.host,
          });
        }
      }
      await view.webContents.loadURL(
        url.href,
        typeof options.userAgent === "string"
          ? { userAgent: options.userAgent }
          : undefined
      );
      if (entry.destroyed) throw new Error("子视图创建已取消");
      entry.owner = entry.window.webContents.id;
      if (options.focus === true) view.webContents.focus();
      return this.descriptor(entry);
    } catch (error) {
      this.close(label);
      throw error;
    }
  }
  private lookup(label: string) {
    const entry = this.entries.get(label);
    if (entry && !entry.destroyed) return entry;
    const window = this.host.windows.get(label);
    if (!window || window.isDestroyed())
      throw new Error("WebView 已关闭：" + label);
    return {
      label,
      windowLabel: label,
      window,
      contents: window.webContents,
      view: undefined,
    };
  }
  async call(label: string, method: string, value?: unknown): Promise<unknown> {
    const entry = this.lookup(label),
      child = this.entries.get(label);
    const scale = this.host.scale(entry.window);
    if (!entry.view) {
      // BrowserWindow owns its primary view outside contentView's public children.
      // Keep root layout coupled to the native window; child views have independent bounds.
      switch (method) {
        case "position":
          return { x: 0, y: 0 };
        case "size": {
          const [width, height] = entry.window.getContentSize();
          return {
            width: Math.round(width * scale),
            height: Math.round(height * scale),
          };
        }
        case "setFocus":
          entry.contents.focus();
          return;
        case "setZoom":
          this.setZoom(entry.contents, value);
          return;
        case "clearAllBrowsingData":
          await entry.contents.session.clearCache();
          await entry.contents.session.clearStorageData();
          return;
        case "setBackgroundColor":
          entry.window.setBackgroundColor(
            value === null ? "#00000000" : windowBackgroundColor(value)
          );
          return;
        case "setAutoResize":
          if (value === true) return;
          break;
        case "close":
          entry.window.close();
          return;
      }
      throw Object.assign(
        new Error(
          "主页面布局随窗口管理，请使用窗口 API 或独立子视图：" + method
        ),
        { code: "WEBVIEW_ROOT_LAYOUT_MANAGED" }
      );
    }

    switch (method) {
      case "position": {
        const b = entry.view.getBounds();
        return { x: Math.round(b.x * scale), y: Math.round(b.y * scale) };
      }
      case "size": {
        const b = entry.view.getBounds();
        return {
          width: Math.round(b.width * scale),
          height: Math.round(b.height * scale),
        };
      }
      case "setSize":
      case "setPosition": {
        const input = value as Record<string, unknown>;
        if (!input || !["Logical", "Physical"].includes(String(input.type)))
          throw new Error("WebView 坐标需指定逻辑或物理单位");
        const factor = input.type === "Physical" ? scale : 1;
        const bounds = entry.view.getBounds();
        const keys =
          method === "setSize"
            ? (["width", "height"] as const)
            : (["x", "y"] as const);
        for (const key of keys)
          bounds[key] = dimension(
            Number(input[key]) / factor,
            method === "setSize" ? 1 : -100000
          );
        entry.view.setBounds(bounds);
        if (child) this.rememberRatios(child);
        return;
      }
      case "setFocus":
        entry.contents.focus();
        return;
      case "hide":
        entry.view.setVisible(false);
        return;
      case "show":
        entry.view.setVisible(true);
        return;
      case "setZoom":
        this.setZoom(entry.contents, value);
        return;
      case "setAutoResize":
        if (!child) return;
        if (typeof value !== "boolean") throw new Error("自动缩放设置无效");
        child.autoResize = value;
        if (value) this.rememberRatios(child);
        return;
      case "clearAllBrowsingData":
        await entry.contents.session.clearCache();
        await entry.contents.session.clearStorageData();
        return;
      case "setBackgroundColor":
        entry.view.setBackgroundColor(
          value === null ? "#00000000" : windowBackgroundColor(value)
        );
        return;
      case "reparent": {
        if (!child)
          throw new Error("主 WebView 随所属窗口管理，请创建独立子视图后移动");
        if (
          typeof value !== "string" ||
          !this.host.windows.get(value) ||
          this.host.windows.get(value)!.isDestroyed()
        )
          throw new Error("目标父窗口已关闭");
        this.detach(child);
        this.attach(child, value);
        child.owner = child.window.webContents.id;
        if (child.local) child.contents.send("aiohub:webview-parent", value);
        return;
      }
      case "close":
        if (child) this.close(label);
        else entry.window.close();
        return;
      default:
        throw Object.assign(new Error("WebView 操作无效：" + method), {
          code: "UNKNOWN_OPERATION",
        });
    }
  }
  private setZoom(contents: Electron.WebContents, value: unknown) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0.2 ||
      value > 10
    )
      throw new Error("WebView 缩放需为 0.2–10");
    contents.setZoomFactor(value);
  }
  close(label: string) {
    const entry = this.entries.get(label);
    if (!entry || entry.destroyed) return;
    entry.destroyed = true;
    this.entries.delete(label);
    this.detach(entry);
    this.host.dispose(entry.contents.id);
    this.host.unregister(entry.contents.id);
    if (!entry.contents.isDestroyed())
      entry.contents.close({ waitForBeforeUnload: false });
    this.host.publish("tauri://destroyed", { label }, label);
  }
  disposeOwner(owner: number) {
    for (const entry of [...this.entries.values()])
      if (entry.owner === owner) this.close(entry.label);
  }
  shutdown() {
    for (const label of [...this.entries.keys()]) this.close(label);
  }
}
