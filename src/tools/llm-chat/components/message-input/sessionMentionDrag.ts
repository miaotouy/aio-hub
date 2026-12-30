// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { createMentionIcon } from "./sessionMentionWidgets";
import "./sessionMentionDrag.css";

export const sessionMentionDragEvent = "chat-session-mention-drag";

export interface SessionMentionDrag {
  phase: "over" | "leave" | "drop";
  sessionId: string;
}

/** Track the pointer inside this webview, alongside the native file drop path. */
export function startSessionMentionDrag(
  start: PointerEvent,
  sessionId: string,
  title: string,
  onDrag: () => void
) {
  let target: Element | null = null;
  let preview: HTMLDivElement | undefined;
  function notify(element: Element, phase: SessionMentionDrag["phase"]) {
    element.dispatchEvent(
      new CustomEvent<SessionMentionDrag>(sessionMentionDragEvent, {
        bubbles: true,
        detail: { phase, sessionId },
      })
    );
  }
  function move(event: PointerEvent) {
    if (event.pointerId !== start.pointerId) return;
    if (!preview) {
      if (
        Math.hypot(
          event.clientX - start.clientX,
          event.clientY - start.clientY
        ) < 6
      )
        return;
      preview = document.createElement("div");
      preview.className = "chat-session-drag-preview";
      preview.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.textContent = title;
      preview.append(createMentionIcon(), label);
      document.body.append(preview);
      onDrag();
    }
    event.preventDefault();
    const x = event.clientX + 14;
    const y = event.clientY + 52 > window.innerHeight
      ? event.clientY - 44
      : event.clientY + 14;
    preview.style.transform = `translate(min(${x}px, 100vw - 100% - 6px), ${y}px)`;
    const next =
      document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest("[data-session-mention-drop]") ?? null;
    if (target === next) return;
    if (target) notify(target, "leave");
    target = next;
    if (target) notify(target, "over");
  }
  function end(event: PointerEvent) {
    if (event.pointerId !== start.pointerId) return;
    if (target && event.type === "pointerup") {
      const landing = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest("[data-session-mention-drop]");
      if (landing === target) notify(target, "drop");
    }
    cleanup();
  }
  function escape(event: KeyboardEvent) {
    if (!preview || event.key !== "Escape") return;
    event.stopPropagation();
    event.preventDefault();
    cleanup();
  }
  function cleanup() {
    preview?.remove();
    preview = undefined;
    if (target) notify(target, "leave");
    target = null;
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", end, true);
    window.removeEventListener("pointercancel", end, true);
    window.removeEventListener("keydown", escape, true);
    window.removeEventListener("blur", cleanup);
  }
  window.addEventListener("pointermove", move, {
    capture: true,
    passive: false,
  });
  window.addEventListener("pointerup", end, true);
  window.addEventListener("pointercancel", end, true);
  window.addEventListener("keydown", escape, true);
  window.addEventListener("blur", cleanup);
  return cleanup;
}
