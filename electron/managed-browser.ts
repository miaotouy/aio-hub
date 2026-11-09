// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  BrowserWindow,
  session as electronSession,
  type Session,
} from "electron";
import {
  browserCaptureRequest,
  browserNavigationUrl,
  BrowserCaptureError,
  browserCaptureResult,
  browserCaptureId,
  type BrowserCaptureRequest,
  type BrowserCaptureResult,
} from "../src/background-runtime/host/browser";
interface Capture {
  abort: AbortController;
  done: Promise<BrowserCaptureResult>;
}
const cancelled = () => new BrowserCaptureError("BROWSER_CANCELLED");
/** Native, unprivileged pages; the Bun owner supplies the shared page kernel. */
export class ManagedBrowser {
  private active = new Map<string, Capture>();
  private resetting?: Promise<void>;
  private cleanupFailed = false;
  capture(input: BrowserCaptureRequest): Promise<BrowserCaptureResult> {
    const request = browserCaptureRequest(input);
    if (this.cleanupFailed)
      return Promise.reject(new BrowserCaptureError("BROWSER_CLEANUP_FAILED"));
    if (this.resetting || this.active.size >= 4 || this.active.has(request.id))
      return Promise.reject(new BrowserCaptureError("BROWSER_BUSY"));
    const abort = new AbortController();
    const timer = setTimeout(
      () => abort.abort(new BrowserCaptureError("BROWSER_TIMEOUT")),
      request.timeoutMs
    );
    const done = Promise.resolve()
      .then(() => this.execute(request, abort.signal))
      .then((result) => {
        abort.signal.throwIfAborted();
        return result;
      })
      .finally(() => {
        clearTimeout(timer);
        this.active.delete(request.id);
      });
    this.active.set(request.id, { abort, done });
    return done;
  }
  async cancel(input: { id: string }): Promise<void> {
    const task = this.active.get(browserCaptureId(input?.id));
    if (!task) return;
    task.abort.abort(cancelled());
    await task.done.catch(() => {});
  }
  reset(): Promise<void> {
    if (this.resetting) return this.resetting;
    const jobs = [...this.active.values()];
    for (const task of jobs) task.abort.abort(cancelled());
    const resetting = Promise.allSettled(jobs.map((task) => task.done))
      .then(() => {
        if (this.cleanupFailed)
          throw new BrowserCaptureError("BROWSER_CLEANUP_FAILED");
      })
      .finally(() => {
        if (this.resetting === resetting) this.resetting = undefined;
      });
    this.resetting = resetting;
    return resetting;
  }
  private async execute(
    request: BrowserCaptureRequest,
    signal: AbortSignal
  ): Promise<BrowserCaptureResult> {
    signal.throwIfAborted();
    const isolated = electronSession.fromPartition(
      "aio-managed-" + request.id,
      { cache: false }
    );
    isolated.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false)
    );
    isolated.setPermissionCheckHandler(() => false);
    isolated.on("will-download", (event) => event.preventDefault());
    const win = new BrowserWindow({
      show: false,
      width: 1440,
      height: 1000,
      focusable: false,
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        devTools: false,
        backgroundThrottling: false,
        safeDialogs: true,
        disableDialogs: true,
      },
    });
    const origin = new URL(request.url).origin;
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    const navigate = (event: { preventDefault(): void }, url: string) => {
      const target = browserNavigationUrl(url, origin);
      if (target === url) return;
      event.preventDefault();
      if (target && !win.isDestroyed())
        void win.loadURL(target).catch(() => {});
    };
    win.webContents.on("will-navigate", navigate);
    win.webContents.on("will-redirect", (event, url, _inPlace, main) => {
      if (main) navigate(event, url);
    });
    let navigation = 0;
    win.webContents.on(
      "did-start-navigation",
      (_event, _url, inPlace, main) => {
        if (main && !inPlace) navigation++;
      }
    );
    let rejectAbort!: (error: unknown) => void;
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject;
    });
    void aborted.catch(() => {});
    const abort = () => rejectAbort(signal.reason ?? cancelled());
    win.webContents.once("render-process-gone", () =>
      rejectAbort(new BrowserCaptureError("BROWSER_PROCESS_EXITED"))
    );
    signal.addEventListener("abort", abort, { once: true });
    win.webContents.on(
      "did-fail-load",
      (_event, code, _description, _url, main) => {
        if (main && code !== -3)
          rejectAbort(new BrowserCaptureError("BROWSER_LOAD_FAILED"));
      }
    );
    win.webContents.on("dom-ready", () => {
      void win.webContents.executeJavaScript(request.script).catch(() => {});
    });
    try {
      void win.loadURL(request.url).catch(() => {});
      while (true) {
        signal.throwIfAborted();
        if (win.isDestroyed() || win.webContents.isDestroyed())
          throw new BrowserCaptureError("BROWSER_PROCESS_EXITED");
        const generation = navigation;
        const state = await Promise.race([
          win.webContents
            .executeJavaScript(
              `JSON.stringify(globalThis[${JSON.stringify(request.resultKey)}] ?? null)`
            )
            .catch(() => undefined),
          aborted,
        ]);
        if (typeof state === "string") {
          if (Buffer.byteLength(state) > 16 * 1024 ** 2)
            throw new BrowserCaptureError("BROWSER_RESULT_INVALID");
          const parsed = JSON.parse(state);
          if (parsed?.state === "failed")
            throw new BrowserCaptureError("BROWSER_ACTION_FAILED");
          if (
            parsed?.state === "complete" &&
            generation === navigation &&
            !win.webContents.isLoadingMainFrame()
          ) {
            const location = new URL(win.webContents.getURL());
            const target =
              parsed.result?.url ?? location.searchParams.get("url");
            return browserCaptureResult({ ...parsed.result, url: target });
          }
        }
        await Promise.race([
          new Promise((resolve) => setTimeout(resolve, 100)),
          aborted,
        ]);
      }
    } finally {
      signal.removeEventListener("abort", abort);
      await this.dispose(win, isolated);
    }
  }
  private async dispose(win: BrowserWindow, isolated: Session) {
    try {
      try {
        if (!win.isDestroyed()) {
          const closed = new Promise<void>((resolve) =>
            win.once("closed", () => resolve())
          );
          win.destroy();
          await closed;
        }
      } finally {
        try {
          await isolated.clearStorageData();
        } finally {
          await isolated.closeAllConnections();
        }
      }
    } catch {
      // Retire the owner if native cleanup failed; a fresh Worker cannot reuse this host.
      this.cleanupFailed = true;
      throw new BrowserCaptureError("BROWSER_CLEANUP_FAILED");
    }
  }
}
