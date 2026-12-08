// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { BrowserWindow, session } from "electron";

function panelUrl(value: string) {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("管理面板仅支持 HTTP 或 HTTPS 地址");
  return url.href;
}

/** VCP pages use their own browser session and have no application preload. */
export class VcpAdminWindow {
  private window?: BrowserWindow;

  async open(value: string) {
    const url = panelUrl(value);
    let win = this.window;
    if (!win || win.isDestroyed()) {
      const isolated = session.fromPartition("persist:vcp-admin-panel");
      isolated.setPermissionRequestHandler((_contents, _permission, callback) =>
        callback(false)
      );
      isolated.setPermissionCheckHandler(() => false);
      await isolated.setProxy({ mode: "direct" });
      win = new BrowserWindow({
        title: "VCP 管理面板 · AIO Hub",
        width: 1200,
        height: 850,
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
      win.setMenuBarVisibility(false);
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      const navigate = (
        event: { preventDefault(): void },
        destination: string
      ) => {
        try {
          panelUrl(destination);
        } catch {
          event.preventDefault();
        }
      };
      win.webContents.on("will-navigate", navigate);
      win.webContents.on("will-redirect", navigate);
      const created = win;
      win.on("closed", () => {
        if (this.window === created) this.window = undefined;
      });
      this.window = win;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    await win.loadURL(url);
  }

  shutdown() {
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = undefined;
  }
}
