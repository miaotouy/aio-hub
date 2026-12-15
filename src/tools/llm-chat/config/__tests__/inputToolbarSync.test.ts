// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { toRaw } from "vue";
import { describe, expect, it, vi } from "vitest";
import { createChatSettingsState } from "../../composables/settings/chat-settings-state";
import { createCompactToolbarLayout } from "../../../../shared/chat/input-toolbar";
import { DEFAULT_SETTINGS } from "../../../../shared/chat/default-settings";
import type { ChatSettingsSave } from "../../../../shared/runtime/chat-settings";
function fixture() {
  let settings = structuredClone(DEFAULT_SETTINGS),
    version = 0;
  const client = {
    read: async () => ({
      settings: structuredClone(settings),
      revision: String(version),
    }),
    save: async (command: ChatSettingsSave) => {
      if (command.expectedRevision !== String(version))
        throw Object.assign(new Error("设置已更新，当前编辑已保留"), {
          code: "CHAT_SETTINGS_CONFLICT",
        });
      settings = structuredClone(command.settings);
      return { revision: String(++version) };
    },
  };
  return {
    client,
    first: createChatSettingsState(client),
    second: createChatSettingsState(client),
  };
}
// Protect new-window initialization, ordered layout arrays and stale editor isolation through the owner.
describe("input toolbar shared settings", () => {
  it("restores defaults and follows visibility/order changes after the initial snapshot without a main window", async () => {
    const { first, second } = fixture();
    await first.loadSettings();
    await first.saveInputToolbarLayout({
      ...createCompactToolbarLayout(),
      statusIds: ["input-tokens", "canvas"],
      groupQuickActionsBySet: true,
    });
    await second.loadSettings();
    expect(second.settings.value).toEqual(first.settings.value);
    for (const layout of [
      createCompactToolbarLayout(),
      {
        ...createCompactToolbarLayout(),
        statusIds: ["canvas", "input-tokens"],
      },
      { ...createCompactToolbarLayout(), statusIds: [] },
    ]) {
      await first.saveInputToolbarLayout(layout);
      await second.refresh();
      expect(second.settings.value.uiPreferences.inputToolbar).toEqual(layout);
    }
  });
  it("preserves removed state images and composition overrides across a full draft save and a second window", async () => {
    const { first, second } = fixture();
    const composition = {
      x: 0,
      y: 0,
      scale: 100,
      opacity: 100,
      fade: 0,
      align: "center",
      vertical: "bottom",
    } as const;
    await first.updateSettings({
      uiPreferences: {
        sidebarPortraits: {
          agent: {
            ...composition,
            order: "bottom",
            height: 40,
            images: { idle: "default", reply: "reply" },
            compositions: { reply: { ...composition, x: 50 } },
          },
        },
      },
    });
    await second.loadSettings();
    const draft = structuredClone(toRaw(second.settings.value));
    const portrait = draft.uiPreferences.sidebarPortraits.agent;
    delete portrait.images.reply;
    delete portrait.compositions?.reply;
    await second.saveDraft(draft, second.revision.value!);
    await first.refresh();
    expect(
      first.settings.value.uiPreferences.sidebarPortraits.agent
    ).toMatchObject({ images: { idle: "default" }, height: 40 });
    expect(
      first.settings.value.uiPreferences.sidebarPortraits.agent.images.reply
    ).toBeUndefined();
    expect(
      first.settings.value.uiPreferences.sidebarPortraits.agent.compositions
        ?.reply
    ).toBeUndefined();
  });
  it("rejects an old form version even after its window has observed another edit", async () => {
    const { first, second } = fixture();
    await Promise.all([first.loadSettings(), second.loadSettings()]);
    const editorVersion = second.revision.value!;
    const draft = { ...createCompactToolbarLayout(), statusIds: [] };
    await first.updateSettings({
      requestSettings: {
        ...first.settings.value.requestSettings,
        timeout: 90000,
      },
    });
    await second.refresh();
    await expect(
      second.saveInputToolbarLayout(draft, editorVersion)
    ).rejects.toMatchObject({ code: "CHAT_SETTINGS_CONFLICT" });
    expect(second.settings.value.requestSettings.timeout).toBe(90000);
    expect(draft.statusIds).toEqual([]);
    await second.refresh();
    expect(second.settings.value).toEqual(first.settings.value);
  });
  it("keeps an accepted local save when an earlier read completes late", async () => {
    const { client } = fixture();
    let release!: (value: Awaited<ReturnType<typeof client.read>>) => void;
    let slow = false;
    const state = createChatSettingsState({
      ...client,
      read: () =>
        slow
          ? new Promise((resolve) => {
              release = resolve;
            })
          : client.read(),
    });
    await state.loadSettings();
    const prior = await client.read();
    slow = true;
    const reading = state.refresh();
    await state.updateSettings({ worldbookIds: ["book"] });
    release(prior);
    await reading;
    expect(state.settings.value.worldbookIds).toEqual(["book"]);
    expect(state.revision.value).toBe("1");
  });
  it("waits for concurrent initial reads before the first edit", async () => {
    const { client } = fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const save = vi.fn(client.save);
    const state = createChatSettingsState({
      read: async () => {
        await gate;
        return client.read();
      },
      save,
    });
    const first = state.loadSettings();
    const second = state.loadSettings();
    const edit = state.updateSettings({ worldbookIds: ["book"] });
    await Promise.resolve();
    expect(save).not.toHaveBeenCalled();
    release();
    await Promise.all([first, second, edit]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].expectedRevision).toBe("0");
    expect(state.settings.value.worldbookIds).toEqual(["book"]);
  });
  it("refreshes the current owner projection after replaying a lost receipt", async () => {
    const { client, second } = fixture();
    let receipt: { revision: string } | undefined;
    const save = vi.fn(async (command: ChatSettingsSave) => {
      if (receipt) return receipt;
      receipt = await client.save(command);
      throw new Error("reply lost");
    });
    const first = createChatSettingsState({ ...client, save });
    await first.loadSettings();
    await expect(
      first.updateSettings({ worldbookIds: ["first"] })
    ).rejects.toThrow("reply lost");
    await second.loadSettings();
    await second.updateSettings({ worldbookIds: ["second"] });
    expect(await first.updateSettings({ worldbookIds: ["first"] })).toEqual({
      revision: "1",
    });
    expect(save.mock.calls[0][0]).toEqual(save.mock.calls[1][0]);
    expect(first.settings.value.worldbookIds).toEqual(["second"]);
    expect(first.revision.value).toBe("2");
  });
  it("merges queued field edits without replaying an old preference snapshot", async () => {
    const { first } = fixture();
    await first.loadSettings();
    await Promise.all([
      first.updateSettings({ graphView: { showBackground: false } }),
      first.updateSettings({ graphView: { showMiniMap: false } }),
    ]);
    expect(first.settings.value.graphView).toMatchObject({
      showBackground: false,
      showMiniMap: false,
    });
    await first.refresh();
    expect(first.revision.value).toBe("2");
  });
});
