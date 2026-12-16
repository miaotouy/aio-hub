// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { BrowserWindow, dialog, session } from "electron";
import { externalUrl } from "./security";

function webUrl(value: string) {
  if (!/^https?:\/\//i.test(value.trim()))
    throw new Error("请填写完整的 ComfyUI 编辑器网址（HTTP 或 HTTPS）");
  return externalUrl(value.trim());
}

function activate(win: BrowserWindow) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Editors are external sites, never application windows or conversion workers. */
export class ComfyEditorWindows {
  private windows = new Map<string, BrowserWindow>();

  async open(target: { connectionId: string; url: string; name: string }) {
    const id = target.connectionId.trim();
    const name = target.name.trim();
    if (!id || !name) throw new Error("请选择 ComfyUI 连接");
    const url = webUrl(target.url);
    if (/[?#]/.test(url)) throw new Error("编辑器网址请只填写服务地址和路径");
    // A login redirect or a change of display name must not replace the canvas.
    const key = createHash("sha256")
      .update(JSON.stringify([id, url]))
      .digest("hex");
    const title = `ComfyUI · ${name} · AIO Hub`;
    const existing = this.windows.get(key);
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
    this.windows.set(key, win);
    win.once("closed", () => {
      if (this.windows.get(key) === win) this.windows.delete(key);
    });
    win.setMenuBarVisibility(false);
    win.on("page-title-updated", (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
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

  async closeAll(): Promise<boolean> {
    for (const win of this.windows.values()) {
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
