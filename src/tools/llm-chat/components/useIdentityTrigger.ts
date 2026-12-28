// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { onScopeDispose } from "vue";

/** Keep a long touch and the browser's subsequent contextmenu/click in one gesture. */
export function useIdentityTrigger(
  edit: () => void,
  open: (button: HTMLElement) => void
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let start: PointerEvent | undefined;
  let consumed = false;
  function cancel() {
    clearTimeout(timer);
    start = undefined;
  }
  onScopeDispose(cancel);
  function show(button: HTMLElement) {
    cancel();
    consumed = true;
    open(button);
  }
  return {
    pointerdown(e: PointerEvent) {
      cancel();
      consumed = false;
      if (e.pointerType !== "touch" || !e.isPrimary) return;
      start = e;
      const button = e.currentTarget as HTMLElement;
      timer = setTimeout(() => show(button), 500);
    },
    pointermove(e: PointerEvent) {
      if (
        start &&
        Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 10
      ) {
        consumed = true;
        cancel();
      }
    },
    pointercancel: cancel,
    pointerleave: cancel,
    pointerup: cancel,
    touchend(e: TouchEvent) {
      if (consumed && e.cancelable) e.preventDefault();
    },
    contextmenu(e: MouseEvent) {
      e.preventDefault();
      e.stopPropagation();
      if (!consumed || (e as PointerEvent).pointerType !== "touch")
        show(e.currentTarget as HTMLElement);
    },
    keydown(e: KeyboardEvent) {
      if (
        e.key !== "ContextMenu" &&
        e.key !== "ArrowDown" &&
        !(e.key === "F10" && e.shiftKey)
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      open(e.currentTarget as HTMLElement);
    },
    click(e: MouseEvent) {
      if (consumed && e.detail > 0) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      edit();
    },
  };
}
