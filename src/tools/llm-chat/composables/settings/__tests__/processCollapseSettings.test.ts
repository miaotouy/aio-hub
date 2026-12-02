// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { createChatSettingsState } from "../chat-settings-state";
import { normalizeChatSettings } from "../../../../../shared/chat/settings";

it("defaults legacy settings to auto collapse and preserves disabling it through save, reload and unrelated updates", async () => {
  let snapshot = {
    settings: normalizeChatSettings({ uiPreferences: { fontSize: 16 } }),
    revision: "initial",
  };
  const chat = createChatSettingsState({
    read: async () => structuredClone(snapshot),
    save: async (command) => {
      snapshot = {
        settings: structuredClone(command.settings),
        revision: crypto.randomUUID(),
      };
      return { revision: snapshot.revision };
    },
  });
  await chat.loadSettings();
  expect(chat.settings.value.uiPreferences.autoCollapseTurnProcess).toBe(true);
  await chat.updateSettings({
    uiPreferences: { autoCollapseTurnProcess: false },
  });
  await chat.updateSettings({ uiPreferences: { fontSize: 18 } });
  await chat.loadSettings(true);
  expect(chat.settings.value.uiPreferences).toMatchObject({
    autoCollapseTurnProcess: false,
    fontSize: 18,
  });
  await chat.resetSettings();
  expect(chat.settings.value.uiPreferences.autoCollapseTurnProcess).toBe(true);
});
