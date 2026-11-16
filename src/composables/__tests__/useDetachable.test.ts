// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { effectScope, nextTick } from "vue";
const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async () => false),
  listen: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("@/platform/native/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/platform/core/env", () => ({ isElectronRuntime: () => true }));
vi.mock("@/platform/native/events", () => ({ listen: mocks.listen }));
import { useDetachable } from "../useDetachable";
const scope = effectScope();
let ended: (() => void) | undefined;
mocks.listen.mockImplementation(async (_: string, handler: () => void) => {
  ended = handler;
  return mocks.stop;
});
afterEach(() => {
  ended?.();
  scope.stop();
  vi.restoreAllMocks();
});
it("keeps click callbacks local, forwards serializable config, and forces cancellation on Escape", async () => {
  let now = 1000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const detachable = scope.run(() => useDetachable())!;
  await nextTick();
  const onClickInstead = vi.fn();
  const config = {
    id: "json-formatter",
    displayName: "JSON",
    type: "tool" as const,
    width: 800,
    height: 600,
    mouseX: 0,
    mouseY: 0,
  };
  detachable.startDetaching({ ...config, onClickInstead });
  now += 150;
  window.dispatchEvent(
    new MouseEvent("mousemove", { screenX: 100, screenY: 100 })
  );
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(mocks.invoke).toHaveBeenCalledWith("start_drag_session", {
    config: { ...config, disableDragDropHandler: false },
  });
  expect(onClickInstead).not.toHaveBeenCalled();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(mocks.invoke).toHaveBeenCalledWith("end_drag_session", {
    cancelled: true,
  });
  expect(detachable.isDetaching.value).toBe(false);
  expect(mocks.stop).toHaveBeenCalled();
  await detachable.detachByClick({ ...config, onClickInstead });
  expect(mocks.invoke).toHaveBeenCalledWith("begin_detach_session", {
    config: {
      ...config,
      disableDragDropHandler: false,
      handleOffsetX: 0,
      handleOffsetY: 0,
    },
  });
});
