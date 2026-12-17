// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  WebContents,
} from "electron";
import { PREVIEW_TIMEOUT_MS } from "../src/shared/runtime/visual-preview";
import type { ViewDocument } from "./managed-webviews";
import type { HostMetadata } from "./shared";

interface Host {
  root: string;
  devOrigin?: string;
  metadata(label: string): HostMetadata;
  create(options: BrowserWindowConstructorOptions): BrowserWindow;
  register(document: ViewDocument, token: string): void;
  dispose(owner: number): void;
  unregister(owner: number): void;
}
interface Preview extends ViewDocument {
  owner: number;
  id: string;
  contentsId: number;
  url: string;
  width: number;
  height: number;
  ready: boolean;
  controller: AbortController;
}

function dimension(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 8192
  )
    throw new Error("预览宽高需为 1 至 8192 的整数");
  return value;
}

// The renderer can hang or disappear while Chromium holds a load/copy callback.
async function bounded<T>(
  preview: Preview,
  task: Promise<T>,
  ms: number
): Promise<T> {
  const { signal } = preview.controller;
  let rejectStopped!: (reason: unknown) => void;
  const stopped = new Promise<never>((_, reject) => {
    rejectStopped = reject;
  });
  const cancel = () => rejectStopped(signal.reason);
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(
    () => preview.controller.abort(new Error("预览视口响应超时")),
    ms
  );
  try {
    const result = await Promise.race([task, stopped]);
    signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

function shellOperation(operation?: string, args?: Record<string, unknown>) {
  switch (operation) {
    case "asset":
    case "local-fonts":
    case "path":
    case "canvas-preview.create":
    case "canvas-preview.update":
    case "canvas-preview.release":
    case "background.start":
      return true;
    case "command":
      return (
        args?.command === "append_app_log" ||
        args?.command === "get_app_config_dir" ||
        args?.command === "get_system_fonts"
      );
    case "background.call": {
      // backendToolsClient.execute submits a diagnostics task and polls it until completion.
      if (args?.method === "tools.getTask") return true;
      const call = args?.payload as
        { toolId?: string; method?: string } | undefined;
      return (
        call?.toolId === "web-canvas" &&
        (args?.method === "tools.query" ||
          (args?.method === "tools.submit" &&
            (call.method === "begin_canvas_preview" ||
              call.method === "report_canvas_runtime_error")))
      );
    }
    default:
      return false;
  }
}

/** Offscreen pages share the app origin for BroadcastChannel, but never join the window registry. */
export class VisualPreviews {
  private previews = new Map<string, Preview>();
  constructor(private host: Host) {}

  documentFor(
    sender: WebContents,
    url: string,
    operation?: string,
    args?: Record<string, unknown>
  ): ViewDocument | undefined {
    if (!shellOperation(operation, args)) return;
    return [...this.previews.values()].find(
      (p) => p.contents === sender && p.url === url
    );
  }

  async open(
    owner: number,
    id: string,
    rawWidth: unknown,
    rawHeight: unknown
  ): Promise<void> {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))
      throw new Error("预览 ID 无效");
    if (this.previews.has(id)) throw new Error("预览视口已存在");
    const width = dimension(rawWidth),
      height = dimension(rawHeight);
    if (width * height > 4096 * 4096)
      throw new Error("预览尺寸过大，请缩小宽高");
    const url = new URL(
      `/visual-preview.html?id=${id}`,
      this.host.devOrigin ?? "aiohub://app/"
    ).href;
    const label = `visual-preview-${id}`;
    const token = randomUUID();
    const win = this.host.create({
      width,
      height,
      useContentSize: true,
      enableLargerThanScreen: true,
      frame: false,
      show: false,
      focusable: false,
      skipTaskbar: true,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        // Fix the CSS and output grids independently of the main window's zoom and monitor DPI.
        offscreen: { deviceScaleFactor: 1 },
        zoomMode: "isolated",
        zoomFactor: 1,
        backgroundThrottling: false,
        disableDialogs: true,
        devTools: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        webviewTag: false,
        preload: path.join(this.host.root, "preload.cjs"),
        additionalArguments: [
          "--aio-bootstrap=" +
            encodeURIComponent(
              JSON.stringify({
                metadata: this.host.metadata(label),
                assetToken: token,
                dragDropEnabled: false,
              })
            ),
        ],
      },
    });
    const contents = win.webContents;
    const preview: Preview = {
      id,
      owner,
      label,
      windowLabel: label,
      window: win,
      contents,
      contentsId: contents.id,
      width,
      height,
      url,
      ready: false,
      controller: new AbortController(),
    };
    this.previews.set(id, preview);
    try {
      // Windows may constrain the initial bounds to the monitor work area.
      win.setContentSize(width, height);
      contents.setAudioMuted(true);
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("will-navigate", (event) => event.preventDefault());
      contents.on("will-redirect", (event) => {
        if (event.isMainFrame) event.preventDefault();
      });
      let started = false;
      contents.on("did-start-navigation", (event) => {
        if (!event.isMainFrame) return;
        if (started || event.url !== url) this.release(preview);
        started = true;
      });
      contents.once("render-process-gone", () => this.release(preview));
      win.once("closed", () => this.release(preview));
      // Fractional desktop DPI can round a native DIP boundary out by one. Pin the
      // renderer viewport before the shell starts layout or announces itself.
      contents.once("did-navigate", () => {
        contents.enableDeviceEmulation({
          screenPosition: "desktop",
          screenSize: { width, height },
          viewPosition: { x: 0, y: 0 },
          viewSize: { width, height },
          deviceScaleFactor: 1,
          scale: 1,
        });
      });
      this.host.register(preview, token);
      // The caller may have a paintable shell while a subframe is still loading.
      const shellReady = new Promise<void>((resolve) =>
        contents.once("dom-ready", () => resolve())
      );
      await bounded(
        preview,
        Promise.race([shellReady, contents.loadURL(url)]),
        PREVIEW_TIMEOUT_MS
      );
      if (contents.getURL() !== url) throw new Error("加载预览页面失败");
      preview.ready = true;
    } catch (error) {
      this.release(preview);
      throw error;
    }
  }

  private owned(owner: number, id: string) {
    const preview = this.previews.get(id);
    if (preview && preview.owner !== owner)
      throw new Error("预览视口属于其他窗口");
    return preview;
  }

  async capture(owner: number, id: string): Promise<string> {
    const preview = this.owned(owner, id);
    if (!preview) throw new Error("预览视口已关闭");
    const { contents, width, height } = preview;
    try {
      if (!preview.ready) throw new Error("预览视口未就绪");
      // Let the shell commit its latest layout, then copy the compositor surface (including
      // out-of-process iframes). A stalled animation clock must not block an already painted page.
      await bounded(
        preview,
        Promise.race([
          contents.executeJavaScriptInIsolatedWorld(1001, [
            {
              code: "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))",
            },
          ]),
          delay(500),
        ]),
        1000
      );
      if (contents.getURL() !== preview.url) throw new Error("预览页面已切换");
      const image = await bounded(
        preview,
        contents.capturePage(
          { x: 0, y: 0, width, height },
          { stayHidden: true }
        ),
        5000
      );
      const size = image.getSize();
      if (image.isEmpty() || size.width !== width || size.height !== height)
        throw new Error(
          `未取得完整预览画面（${size.width} × ${size.height}），请调整尺寸后重试`
        );
      const png = image.toPNG();
      if (!png.length) throw new Error("预览图片编码失败");
      return "data:image/png;base64," + png.toString("base64");
    } catch (error) {
      this.release(preview);
      throw error;
    }
  }

  close(owner: number, id: string) {
    const preview = this.owned(owner, id);
    if (preview) this.release(preview);
  }
  private release(preview: Preview) {
    if (this.previews.get(preview.id) !== preview) return;
    this.previews.delete(preview.id);
    preview.controller.abort(new Error("预览视口已关闭"));
    try {
      this.host.dispose(preview.contentsId);
    } finally {
      this.host.unregister(preview.contentsId);
      if (!preview.window.isDestroyed()) preview.window.destroy();
    }
  }
  disposeOwner(owner: number) {
    for (const preview of this.previews.values())
      if (preview.owner === owner) this.release(preview);
  }
  shutdown() {
    for (const preview of this.previews.values()) this.release(preview);
  }
}
