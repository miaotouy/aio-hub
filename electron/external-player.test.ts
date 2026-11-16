// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { ExternalPlayer } from "./external-player";
function setup() {
  const handle = Buffer.alloc(8);
  handle.writeBigUInt64LE(123n);
  let destroyed = false;
  const win = {
    isDestroyed: () => destroyed,
    getNativeWindowHandle: () => handle,
    setIgnoreMouseEvents: vi.fn(),
    setHasShadow: vi.fn(),
    setPosition: vi.fn(),
    setSize: vi.fn(),
    showInactive: vi.fn(),
    destroy: vi.fn(() => {
      destroyed = true;
      windows.delete("danmaku-overlay");
    }),
  };
  const windows = new Map<string, typeof win>();
  const native = vi.fn(
    async (
      command: string,
      _args: Record<string, unknown>
    ): Promise<unknown> =>
      command === "get_player_window_rect"
        ? {
            x: 200,
            y: 100,
            width: 800,
            height: 600,
            scaleFactor: 2,
            isFullscreen: false,
          }
        : null
  );
  const create = vi.fn(async () => {
    destroyed = false;
    windows.set("danmaku-overlay", win);
  });
  const service = new ExternalPlayer({
    root: ".",
    windows,
    create,
    platform: "win32",
    native,
    toDip: (rect) => ({
      x: rect.x / 2,
      y: rect.y / 2,
      width: rect.width / 2,
      height: rect.height / 2,
    }),
  });
  return { service, win, windows, native, create };
}
describe("external player overlay host", () => {
  it("creates a transparent click-through overlay at the target client rect and keeps it behind unrelated applications", async () => {
    const { service, create, win, native } = setup();
    expect(
      await service.run(1, "create_danmaku_overlay_window", { targetHwnd: 45 })
    ).toBe("danmaku-overlay");
    expect(create).toHaveBeenCalledWith(
      "danmaku-overlay",
      expect.objectContaining({
        transparent: true,
        visible: false,
        skipTaskbar: true,
        minWidth: 1,
        minHeight: 1,
      })
    );
    expect(win.setPosition).toHaveBeenCalledWith(100, 50);
    expect(win.setSize).toHaveBeenCalledWith(400, 300);
    expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    expect(native).toHaveBeenLastCalledWith("set_overlay_zorder", {
      overlayHwnd: 123,
      targetHwnd: 45,
      topmost: false,
    });
    await service.run(2, "close_danmaku_overlay_window", {});
    expect(win.isDestroyed()).toBe(false);
    service.disposeOwner(1);
    expect(win.isDestroyed()).toBe(true);
  });
  it("does not revive an overlay when its owning document closes during native lookup", async () => {
    const { service, native, create } = setup();
    let finish!: (value: unknown) => void;
    native.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const request = service.run(1, "create_danmaku_overlay_window", {
      targetHwnd: 45,
    });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    service.disposeOwner(1);
    finish({ x: 0, y: 0, width: 100, height: 100, scaleFactor: 1 });
    await expect(request).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });
  it("cleans up a created overlay if native z-order setup fails", async () => {
    const { service, native, win } = setup();
    native.mockImplementation(async (command) => {
      if (command === "get_player_window_rect")
        return { x: 0, y: 0, width: 100, height: 100, scaleFactor: 1 };
      throw Error("target closed");
    });
    await expect(
      service.run(1, "create_danmaku_overlay_window", { targetHwnd: 45 })
    ).rejects.toThrow("target closed");
    expect(win.isDestroyed()).toBe(true);
  });
});
