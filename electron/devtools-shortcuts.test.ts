// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { WebContents } from "electron";
import { installDevToolsShortcuts } from "./devtools-shortcuts";
it("toggles the focused window's developer tools without intercepting ordinary or repeated keys", () => {
  const contents = Object.assign(new EventEmitter(), {
    isDevToolsOpened: vi.fn(() => false),
    openDevTools: vi.fn(),
    closeDevTools: vi.fn(),
  });
  installDevToolsShortcuts(contents as unknown as WebContents);
  const event = { preventDefault: vi.fn() };
  contents.emit("before-input-event", event, { type: "keyDown", key: "a" });
  contents.emit("before-input-event", event, {
    type: "keyDown",
    key: "F12",
    isAutoRepeat: true,
  });
  expect(event.preventDefault).not.toHaveBeenCalled();
  contents.emit("before-input-event", event, { type: "keyDown", key: "F12" });
  expect(contents.openDevTools).toHaveBeenCalledWith({ mode: "detach" });
  contents.isDevToolsOpened.mockReturnValue(true);
  contents.emit("before-input-event", event, { type: "keyDown", key: "F12" });
  expect(contents.closeDevTools).toHaveBeenCalledOnce();
  contents.isDevToolsOpened.mockReturnValue(false);
  contents.emit("before-input-event", event, {
    type: "keyDown",
    key: "I",
    ...(process.platform === "darwin"
      ? { meta: true, alt: true }
      : { control: true, shift: true }),
  });
  expect(contents.openDevTools).toHaveBeenCalledTimes(2);
});
