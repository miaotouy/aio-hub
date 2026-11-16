// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { ElectronWebview } from "./webview";
import { LogicalSize, PhysicalPosition, Position, Size } from "../native/dpi";
afterEach(() => {
  delete (window as any).aiohub;
});
it("uses the live parent identity and preserves wrapped SDK coordinates and physical result methods", async () => {
  const request = vi.fn(
    async (_operation: string, args?: Record<string, unknown>) => ({
      ok: true,
      value: args?.method === "size" ? { width: 600, height: 300 } : undefined,
    })
  );
  Object.assign(window, {
    aiohub: {
      platform: "electron",
      metadata: { label: "old-parent", webviewLabel: "child" },
      currentWindowLabel: () => "new-parent",
      request,
    },
  });
  const view = ElectronWebview.getCurrent();
  expect(view.label).toBe("child");
  expect(view.window.label).toBe("new-parent");
  await view.setSize(new Size(new LogicalSize(300, 150)));
  await view.setPosition(new Position(new PhysicalPosition(40, 50)));
  expect(request).toHaveBeenCalledWith("webview.call", {
    label: "child",
    method: "setSize",
    value: { type: "Logical", width: 300, height: 150 },
  });
  expect(request).toHaveBeenCalledWith("webview.call", {
    label: "child",
    method: "setPosition",
    value: { type: "Physical", x: 40, y: 50 },
  });
  expect((await view.size()).toLogical(2)).toEqual(new LogicalSize(300, 150));
});
