// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({
  clear: vi.fn(),
  connections: vi.fn(),
  destroyed: vi.fn(),
  created: vi.fn(),
}));
vi.mock("electron", () => ({
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      on() {},
      clearStorageData: native.clear,
      closeAllConnections: native.connections,
    }),
  },
  BrowserWindow: class extends EventEmitter {
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {},
      isDestroyed: () => false,
      executeJavaScript: async () =>
        JSON.stringify({
          state: "complete",
          result: {
            html: "<article>Content</article>",
            title: "Title",
            url: "https://example.com/",
          },
        }),
      getURL: () =>
        "http://12345678123412341234123456789abc.localhost:12345/proxy?url=https%3A%2F%2Fexample.com%2F",
      isLoadingMainFrame: () => false,
    });
    constructor() {
      super();
      native.created();
    }
    isDestroyed() {
      return this.destroyed;
    }
    async loadURL() {}
    destroy() {
      this.destroyed = true;
      native.destroyed();
      this.emit("closed");
    }
  },
}));
import { ManagedBrowser } from "./managed-browser";
// A failed native cleanup must close the page, attempt connection cleanup and prevent reuse by a new Worker.
it("retires the page owner after native storage cleanup fails", async () => {
  native.clear.mockRejectedValueOnce(Error("native cleanup failed"));
  const browser = new ManagedBrowser();
  const request = {
    id: "12345678-1234-1234-1234-123456789abc",
    resultKey: "__aioCapture_12345678123412341234123456789abc",
    script: "void 0",
    timeoutMs: 1000,
    url: "http://12345678123412341234123456789abc.localhost:12345/proxy?url=https%3A%2F%2Fexample.com%2F",
  };
  await expect(browser.capture(request)).rejects.toMatchObject({
    code: "BROWSER_CLEANUP_FAILED",
  });
  expect(native.destroyed).toHaveBeenCalledTimes(1);
  expect(native.connections).toHaveBeenCalledTimes(1);
  await expect(browser.reset()).rejects.toMatchObject({
    code: "BROWSER_CLEANUP_FAILED",
  });
  await expect(
    browser.capture({ ...request, id: "22345678-1234-1234-1234-123456789abc" })
  ).rejects.toThrow("重启应用");
  expect(native.created).toHaveBeenCalledTimes(1);
});
