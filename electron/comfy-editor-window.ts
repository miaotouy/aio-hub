// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import { BrowserWindow, dialog, session, type WebContents } from "electron";
import installComfyPublish from "../src/platform/browser/comfy-publish.js";
import type {
  ComfyEditorOutputs,
  ComfyImageRequest,
  ComfyPublication,
} from "../src/shared/runtime/comfyui";
import { externalUrl } from "./security";

type Target = { connectionId: string; url: string };
type Grant = { token: string; enabled: boolean; apiBaseUrl?: string };
type Editor = {
  win: BrowserWindow;
  connectionId: string;
  editorUrl: string;
  grant?: Grant;
};

function webUrl(value: string) {
  if (!/^https?:\/\//i.test(value.trim()) || !URL.canParse(value))
    throw new Error("请填写完整的 ComfyUI 编辑器网址（HTTP 或 HTTPS）");
  return externalUrl(value.trim());
}

function editorTarget(target: Target) {
  const id = target.connectionId.trim();
  if (!id) throw new Error("请选择 ComfyUI 连接");
  const url = webUrl(target.url);
  if (/[?#]/.test(url)) throw new Error("编辑器网址请只填写服务地址和路径");
  const key = createHash("sha256")
    .update(JSON.stringify([id, url]))
    .digest("hex");
  return { id, url, key };
}

function matchesEntry(current: string, entry: string) {
  try {
    return webUrl(current).replace(/\/+$/, "") === entry.replace(/\/+$/, "");
  } catch {
    return false;
  }
}

function atEntry({ win, editorUrl }: Editor) {
  return (
    !win.isDestroyed() &&
    !win.webContents.isDestroyed() &&
    !win.webContents.isLoadingMainFrame() &&
    matchesEntry(win.webContents.getURL(), editorUrl)
  );
}

function activate(win: BrowserWindow) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Editors are external sites, never application windows or conversion workers. */
export class ComfyEditorWindows {
  private windows = new Map<string, Editor>();

  constructor(
    private mainWindow: () => BrowserWindow | undefined,
    private publishOwned: (
      owner: number,
      event: string,
      payload: ComfyPublication | ComfyImageRequest | ComfyEditorOutputs
    ) => void
  ) {}

  async open(target: Target & { name: string }) {
    const name = target.name.trim();
    if (!name) throw new Error("请选择 ComfyUI 连接");
    const { id, url, key } = editorTarget(target);
    // A login redirect or a change of display name must not replace the canvas.
    const title = `ComfyUI · ${name} · AIO Hub`;
    const existing = this.windows.get(key)?.win;
    if (existing && !existing.isDestroyed()) {
      existing.setTitle(title);
      activate(existing);
      return;
    }

    // Even editors sharing an origin can keep separate login and draft storage.
    const isolated = session.fromPartition(`persist:comfy-editor-${key}`);
    isolated.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false)
    );
    isolated.setPermissionCheckHandler(() => false);
    const win = new BrowserWindow({
      title,
      width: 1440,
      height: 960,
      minWidth: 640,
      minHeight: 480,
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    });
    // Register before the first await so repeated clicks and quit see this window.
    const editor: Editor = { win, connectionId: id, editorUrl: url };
    this.windows.set(key, editor);
    win.once("closed", () => {
      if (this.windows.get(key) === editor) this.windows.delete(key);
    });
    win.setMenuBarVisibility(false);
    win.on("page-title-updated", (event) => event.preventDefault());
    // A committed reload replaces the document even when its URL stays the same.
    win.webContents.on("did-navigate", () => {
      editor.grant = undefined;
    });
    win.webContents.on("did-navigate-in-page", (_event, next, main) => {
      if (main && !matchesEntry(next, url)) editor.grant = undefined;
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      const grant = editor.grant;
      if (
        grant?.enabled &&
        url === `https://aiohub.invalid/comfy-publish/${grant.token}`
      )
        void this.takePublish(editor, grant);
      return { action: "deny" };
    });
    const navigate = (event: Electron.Event<{ url: string }>) => {
      try {
        webUrl(event.url);
      } catch {
        event.preventDefault();
      }
    };
    win.webContents.on("will-navigate", navigate);
    win.webContents.on("will-redirect", navigate);
    win.webContents.on("will-prevent-unload", (event) => {
      activate(win);
      const answer = dialog.showMessageBoxSync(win, {
        type: "warning",
        message: `离开“${win.getTitle()}”？`,
        detail: "编辑器中未保存的更改可能会丢失。",
        buttons: ["留在此页", "离开"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      // In Electron preventDefault overrides the page's veto, allowing unload.
      if (answer === 1) event.preventDefault();
    });
    activate(win);
    try {
      await isolated.setProxy({ mode: "direct" });
      if (!win.isDestroyed()) await win.loadURL(url);
    } catch (error) {
      // Closing during startup or a superseding navigation can abort loadURL.
      if (
        win.isDestroyed() ||
        (error as NodeJS.ErrnoException).code === "ERR_ABORTED"
      )
        return;
      win.close();
      throw error;
    }
  }

  async enablePublish(
    sender: WebContents,
    target: Target & { apiBaseUrl?: string }
  ) {
    const main = this.mainWindow();
    if (!main || main.isDestroyed() || sender !== main.webContents)
      throw new Error("请在 AIO 主窗口启用 AIO 工具栏");
    const { key } = editorTarget(target);
    const editor = this.windows.get(key);
    if (!editor || editor.win.isDestroyed())
      throw new Error("请先打开此连接的 ComfyUI 编辑器");
    if (!atEntry(editor)) throw new Error("请先回到此连接的 ComfyUI 编辑页");

    const grant = {
      token: randomUUID(),
      enabled: false,
      apiBaseUrl: target.apiBaseUrl,
    };
    editor.grant = grant;
    const script = `(${installComfyPublish.toString()})(${JSON.stringify(editor.editorUrl)},${JSON.stringify(grant.token)})`;
    const enabled = await editor.win.webContents.mainFrame
      .executeJavaScript(script)
      .catch(() => false);
    if (editor.grant !== grant || !atEntry(editor) || enabled !== true)
      throw new Error("请先打开兼容的 ComfyUI 编辑页，等画布加载完成后再试");
    grant.enabled = true;
    activate(editor.win);
  }

  private async takePublish(editor: Editor, grant: Grant) {
    if (!atEntry(editor)) return;
    const key = JSON.stringify("__aioPublish_" + grant.token);
    const content = await editor.win.webContents.mainFrame
      .executeJavaScript(`globalThis[${key}]?.() ?? null`)
      .catch(() => null);
    if (
      editor.grant !== grant ||
      !atEntry(editor) ||
      typeof content !== "string" ||
      !content ||
      Buffer.byteLength(content) > 4 * 1024 * 1024
    )
      return;
    const main = this.mainWindow();
    if (!main || main.isDestroyed() || main.webContents.isDestroyed()) return;
    const source = {
      connectionId: editor.connectionId,
      editorUrl: editor.editorUrl,
    };
    if (content.startsWith("outputs:")) {
      if (!grant.apiBaseUrl || content.length > 16384) return;
      this.publishOwned(main.webContents.id, "comfyui:outputs", {
        ...source,
        sourceApiBaseUrl: grant.apiBaseUrl,
        content: content.slice(8),
      });
    } else if (
      content.startsWith(`pick:${grant.token}:`) &&
      content.length < 80
    )
      this.publishOwned(main.webContents.id, "comfyui:pick-image", {
        ...source,
        requestId: content,
      });
    else
      this.publishOwned(main.webContents.id, "comfyui:publish", {
        ...source,
        content,
      });
    activate(main);
  }

  async editorImage(
    sender: WebContents,
    request: ComfyImageRequest,
    filename: string | null
  ) {
    if (sender !== this.mainWindow()?.webContents) return false;
    const { key } = editorTarget({
      connectionId: request.connectionId,
      url: request.editorUrl,
    });
    const editor = this.windows.get(key);
    const grant = editor?.grant;
    if (
      !editor ||
      !grant?.enabled ||
      !request.requestId.startsWith(`pick:${grant.token}:`) ||
      !atEntry(editor)
    )
      return false;
    const handler = JSON.stringify("__aioPublish_" + grant.token);
    const ok = await editor.win.webContents.mainFrame
      .executeJavaScript(
        `globalThis[${handler}]?.image?.(${JSON.stringify(request.requestId)},${JSON.stringify(filename)}) ?? false`
      )
      .catch(() => false);
    if (ok !== true || editor.grant !== grant || !atEntry(editor)) return false;
    if (filename) activate(editor.win);
    return true;
  }

  async closeAll(): Promise<boolean> {
    for (const { win } of this.windows.values()) {
      if (win.isDestroyed()) continue;
      const closed = await new Promise<boolean>((resolve) => {
        const onClosed = () => resolve(true);
        win.once("closed", onClosed);
        // Runs after the dialog handler. A confirmed leave still waits for closed.
        win.webContents.once("will-prevent-unload", (event) => {
          if (event.defaultPrevented) return;
          win.off("closed", onClosed);
          resolve(false);
        });
        win.close();
      });
      if (!closed) return false;
    }
    return true;
  }
}
