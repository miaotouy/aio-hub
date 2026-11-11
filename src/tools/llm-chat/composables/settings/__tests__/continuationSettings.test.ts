// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { createChatSettingsState } from "../chat-settings-state";
import { normalizeChatSettings } from "../../../../../shared/chat/settings";
import { DEFAULT_SETTINGS } from "../../../../../shared/chat/default-settings";
import { DEFAULT_CONTINUATION_SETTINGS } from "../../../../../llm-apis/continuation";
describe("chat continuation preferences", () => {
  it("starts with the shared policy and merges a partial legacy saved policy", () => {
    expect(normalizeChatSettings({}).continuation).toEqual(
      DEFAULT_CONTINUATION_SETTINGS
    );
    expect(
      normalizeChatSettings({
        continuation: { mode: "prompt", deduplicate: false },
      }).continuation
    ).toEqual({
      ...DEFAULT_CONTINUATION_SETTINGS,
      mode: "prompt",
      deduplicate: false,
    });
  });
  it("persists custom preferences through unrelated updates and resets to the shared defaults", async () => {
    const save = vi.fn(async () => ({ revision: crypto.randomUUID() }));
    const chat = createChatSettingsState({
      read: async () => ({
        settings: structuredClone(DEFAULT_SETTINGS),
        revision: "initial",
      }),
      save,
    });
    await chat.loadSettings();
    const custom = {
      ...chat.settings.value.continuation,
      mode: "prompt" as const,
      deepseekThinking: "disabled" as const,
      prompt: "继续写作。",
      tailLength: 2400,
      deduplicate: false,
    };
    await chat.updateSettings({ continuation: custom });
    await chat.updateSettings({
      requestSettings: {
        ...chat.settings.value.requestSettings,
        timeout: 90000,
      },
    });
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          continuation: custom,
          requestSettings: expect.objectContaining({ timeout: 90000 }),
        }),
      })
    );
    expect(chat.settings.value.continuation).toEqual(custom);
    await chat.resetSettings();
    expect(chat.settings.value.continuation).toEqual(
      DEFAULT_CONTINUATION_SETTINGS
    );
  });
});
