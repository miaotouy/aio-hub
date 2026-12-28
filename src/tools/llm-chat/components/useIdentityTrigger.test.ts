// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { effectScope } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import { useIdentityTrigger } from "./useIdentityTrigger";

afterEach(() => {
  vi.useRealTimers();
});
function setup() {
  vi.useFakeTimers();
  const scope = effectScope();
  const edit = vi.fn(),
    menu = vi.fn();
  const handlers = scope.run(() => useIdentityTrigger(edit, menu))!;
  const button = document.createElement("button");
  const touch = {
    currentTarget: button,
    isPrimary: true,
    pointerType: "touch",
    clientX: 5,
    clientY: 5,
  } as unknown as PointerEvent;
  return { scope, edit, menu, handlers, button, touch };
}
it("lets a tap edit, but consumes the compatibility click following a long touch", () => {
  const { scope, handlers, edit, menu, button, touch } = setup();
  const click = new MouseEvent("click", { detail: 1 });
  handlers.pointerdown(touch);
  vi.advanceTimersByTime(600);
  handlers.pointerup();
  handlers.click(click);
  expect(menu).toHaveBeenCalledExactlyOnceWith(button);
  expect(edit).not.toHaveBeenCalled();
  handlers.pointerdown(touch);
  handlers.pointerup();
  handlers.click(click);
  vi.advanceTimersByTime(600);
  expect(edit).toHaveBeenCalledOnce();
  expect(menu).toHaveBeenCalledOnce();
  scope.stop();
});
it("aborts a pending long press on movement, pointer cancellation and disposal", () => {
  const { handlers, scope, touch, menu, edit } = setup();
  handlers.pointerdown(touch);
  handlers.pointermove({ ...touch, clientX: 42 } as PointerEvent);
  vi.advanceTimersByTime(600);
  handlers.click(new MouseEvent("click", { detail: 1 }));
  handlers.pointerdown(touch);
  handlers.pointercancel();
  vi.advanceTimersByTime(600);
  handlers.pointerdown(touch);
  scope.stop();
  vi.advanceTimersByTime(600);
  expect(menu).not.toHaveBeenCalled();
  expect(edit).not.toHaveBeenCalled();
});
