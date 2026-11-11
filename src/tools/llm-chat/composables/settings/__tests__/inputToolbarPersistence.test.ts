// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChatSettingsState } from "../chat-settings-state";
import { DEFAULT_SETTINGS } from "../../../../../shared/chat/default-settings";
import { createDefaultMessageToolbarLayout } from "../../../../../shared/chat/message-toolbar";
import {
  createCompactToolbarLayout,
  createLegacyToolbarLayout,
} from "../../../../../shared/chat/input-toolbar";
const save = vi.fn();
let saved = structuredClone(DEFAULT_SETTINGS);
let chat: ReturnType<typeof createChatSettingsState>;
beforeEach(async () => {
  saved = structuredClone(DEFAULT_SETTINGS);
  save.mockReset().mockImplementation(async (command) => {
    saved = structuredClone(command.settings);
    return { revision: "saved" };
  });
  chat = createChatSettingsState({
    read: async () => ({
      settings: structuredClone(saved),
      revision: "initial",
    }),
    save,
  });
  await chat.loadSettings();
});
// Protect publication after persistence, independent of the storage implementation and window role.
describe("toolbar layout persistence", () => {
  it("publishes only the accepted layout and preserves unrelated preferences", async () => {
    const original = chat.settings.value.uiPreferences.inputToolbar;
    let finish!: (receipt: { revision: string }) => void;
    save.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const layout = createLegacyToolbarLayout();
    layout.statusIds = ["input-tokens", "canvas"];
    const pending = chat.saveInputToolbarLayout(layout);
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(chat.settings.value.uiPreferences.inputToolbar).toBe(original);
    const fontSize = chat.settings.value.uiPreferences.fontSize;
    finish({ revision: "saved" });
    await pending;
    expect(chat.settings.value.uiPreferences.inputToolbar).toEqual(layout);
    expect(chat.settings.value.uiPreferences.fontSize).toBe(fontSize);
  });
  it("preserves an empty input layout after failure and retries the exact accepted operation identity", async () => {
    const original = chat.settings.value.uiPreferences.inputToolbar;
    const layout = {
      ...createCompactToolbarLayout(),
      pinnedActionIds: [],
      statusIds: [],
    };
    save.mockRejectedValueOnce(new Error("disk full"));
    await expect(chat.saveInputToolbarLayout(layout)).rejects.toThrow(
      "disk full"
    );
    expect(chat.settings.value.uiPreferences.inputToolbar).toBe(original);
    const uncertain = save.mock.calls[0][0];
    await chat.saveInputToolbarLayout(layout);
    expect(save.mock.calls[1][0]).toEqual(uncertain);
    expect(chat.settings.value.uiPreferences.inputToolbar).toEqual(layout);
  });
  it("persists message layout choices without replacing the input layout", async () => {
    const input = JSON.parse(
      JSON.stringify(chat.settings.value.uiPreferences.inputToolbar)
    );
    const layout = {
      ...createDefaultMessageToolbarLayout(),
      pinnedActionIds: ["copy"],
      expanded: true,
    };
    await chat.saveMessageToolbarLayout(layout);
    expect(chat.settings.value.uiPreferences.messageToolbar).toEqual(layout);
    expect(chat.settings.value.uiPreferences.inputToolbar).toEqual(input);
  });
  it("keeps the active message layout after a failure and can retry an empty layout", async () => {
    const original = chat.settings.value.uiPreferences.messageToolbar;
    const layout = {
      ...createDefaultMessageToolbarLayout(),
      pinnedActionIds: [],
    };
    save.mockRejectedValueOnce(new Error("disk full"));
    await expect(chat.saveMessageToolbarLayout(layout)).rejects.toThrow(
      "disk full"
    );
    expect(chat.settings.value.uiPreferences.messageToolbar).toBe(original);
    await chat.saveMessageToolbarLayout(layout);
    expect(
      chat.settings.value.uiPreferences.messageToolbar.pinnedActionIds
    ).toEqual([]);
  });
});
