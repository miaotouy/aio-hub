// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { WebContents } from "electron";
/** Bind to each application window, without global shortcuts or renderer IPC. */
export function installDevToolsShortcuts(contents: WebContents) {
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isAutoRepeat) return;
    const f12 =
      input.key === "F12" &&
      !input.alt &&
      !input.control &&
      !input.meta &&
      !input.shift;
    const inspect =
      input.key.toLowerCase() === "i" &&
      (process.platform === "darwin"
        ? input.meta && input.alt && !input.control && !input.shift
        : input.control && input.shift && !input.alt && !input.meta);
    if (!f12 && !inspect) return;
    event.preventDefault();
    if (contents.isDevToolsOpened()) contents.closeDevTools();
    else contents.openDevTools({ mode: "detach" });
  });
}
