// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceWindows } from "./workspace-windows";
import { DragSessions } from "./drag-sessions";
const fixtures: ReturnType<typeof fixture>[] = [];
function fixture(creation?: Promise<void>) {
  let cursor = { x: 20, y: 30 },
    input = { pressed: true, escape: false };
  const windows = new Map<string, ReturnType<typeof makeWindow>>();
  const emit = vi.fn();
  const makeWindow = () => {
    let destroyed = false;
    return {
      isDestroyed: () => destroyed,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
      showInactive: vi.fn(),
      focus: vi.fn(),
      destroy: vi.fn(() => {
        destroyed = true;
      }),
      close: vi.fn(),
      setTitle: vi.fn(),
      setIgnoreMouseEvents: vi.fn(),
      setSkipTaskbar: vi.fn(),
      setHasShadow: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      setResizable: vi.fn(),
      setPosition: vi.fn(),
      getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    };
  };
  const workspace = new WorkspaceWindows({
    windows,
    create: async (label) => {
      await creation;
      windows.set(label, makeWindow());
    },
    emit,
    transparent: true,
  });
  const error = vi.fn();
  const drag = new DragSessions({
    workspace,
    windows,
    cursor: () => cursor,
    input: () => input,
    emit,
    error,
  });
  const result = {
    workspace,
    drag,
    windows,
    emit,
    error,
    move: (x: number, y: number) => {
      cursor = { x, y };
    },
    release: () => {
      input = { pressed: false, escape: false };
    },
    escape: () => {
      input.escape = true;
    },
  };
  fixtures.push(result);
  return result;
}
const config = {
  id: "json-formatter",
  displayName: "JSON",
  type: "tool",
  width: 800,
  height: 600,
  mouseX: 20,
  mouseY: 30,
  handleOffsetX: 10,
  handleOffsetY: 15,
};
afterEach(() => {
  for (const f of fixtures) f.drag.shutdown();
  fixtures.length = 0;
});
it("follows the global DIP cursor with handle offset and finalizes on release outside the source window", async () => {
  const f = fixture();
  await f.drag.start(1, config);
  const preview = f.windows.get("detached-json-formatter")!;
  expect(preview.showInactive).toHaveBeenCalled();
  f.move(300, -100);
  f.release();
  await expect.poll(() => f.workspace.detached.size).toBe(1);
  expect(preview.setPosition).toHaveBeenLastCalledWith(290, -115);
  expect(preview.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
  expect(preview.setAlwaysOnTop).toHaveBeenLastCalledWith(false);
  expect(f.emit).toHaveBeenCalledWith(1, "drag-session-ended", {});
});
it("cancels sub-threshold releases and ESC after moving beyond the threshold", async () => {
  for (const escape of [false, true]) {
    const f = fixture();
    await f.drag.start(1, config);
    if (escape) {
      f.move(400, 500);
      f.escape();
    } else f.release();
    const preview = f.windows.get("detached-json-formatter")!;
    await expect.poll(() => preview.isDestroyed()).toBe(true);
    expect(f.workspace.detached.size).toBe(0);
  }
});
it("rejects another owner's finish and cancels a pending preview on owner navigation", async () => {
  let ready!: () => void;
  const f = fixture(
    new Promise((resolve) => {
      ready = resolve;
    })
  );
  const started = f.drag.start(1, config);
  await expect(f.drag.end(2)).rejects.toThrow("其他窗口");
  f.drag.disposeOwner(1);
  ready();
  await expect(started).rejects.toThrow("已取消");
  expect(f.windows.get("detached-json-formatter")?.isDestroyed()).toBe(true);
  expect(f.workspace.detached.size).toBe(0);
});
it("allows release while a preview is loading and applies explicit cancellation", async () => {
  let ready!: () => void;
  const f = fixture(
    new Promise((resolve) => {
      ready = resolve;
    })
  );
  const started = f.drag.start(1, config);
  f.move(500, 500);
  const ended = f.drag.end(1, true);
  ready();
  await started;
  expect(await ended).toBe(false);
  expect(f.windows.get("detached-json-formatter")?.isDestroyed()).toBe(true);
});
