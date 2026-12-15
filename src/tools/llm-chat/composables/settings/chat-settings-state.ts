// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, shallowRef } from "vue";
import { DEFAULT_SETTINGS } from "../../../../shared/chat/default-settings";
import {
  mergeContextDefaults,
  normalizeChatSettings,
} from "../../../../shared/chat/settings";
import { normalizeInputToolbarLayout } from "../../../../shared/chat/input-toolbar";
import { normalizeMessageToolbarLayout } from "../../../../shared/chat/message-toolbar";
import type { ChatSettings } from "../../../../shared/chat/types/settings";
import type { InputToolbarLayout } from "../../../../shared/chat/types/input-toolbar";
import type { MessageToolbarLayout } from "../../../../shared/chat/types/message-toolbar";
import type {
  ChatSettingsSave,
  ChatSettingsSnapshot,
} from "../../../../shared/runtime/chat-settings";
export type ChatSettingsUpdate = {
  [K in keyof ChatSettings]?: ChatSettings[K] extends unknown[]
    ? ChatSettings[K]
    : ChatSettings[K] extends object
      ? Partial<ChatSettings[K]>
      : ChatSettings[K];
};
interface Client {
  read(): Promise<ChatSettingsSnapshot>;
  save(command: ChatSettingsSave): Promise<{ revision: string }>;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
/** Saved projection and ordered commands; form drafts stay with their editors. */
export function createChatSettingsState(
  client: Client,
  report: (error: unknown) => void = () => {}
) {
  const settings = ref<ChatSettings>(normalizeChatSettings(DEFAULT_SETTINGS));
  const revision = ref<string | null>(null),
    isLoaded = ref(false),
    saving = ref(false);
  const pending = shallowRef<ChatSettingsSave | null>(null);
  let writes: Promise<unknown> = Promise.resolve(),
    epoch = 0,
    reread = false;
  const accept = (snapshot: ChatSettingsSnapshot) => {
    settings.value = clone(snapshot.settings);
    revision.value = snapshot.revision;
    isLoaded.value = true;
  };
  let reading: Promise<void> | undefined,
    requested = 0;
  function refresh(): Promise<void> {
    if (saving.value || pending.value) {
      reread = true;
      return Promise.resolve();
    }
    requested++;
    if (reading) return reading;
    reading = (async () => {
      try {
        for (;;) {
          const turn = requested,
            started = epoch;
          const snapshot = await client.read();
          if (turn !== requested) continue;
          if (started === epoch && !saving.value && !pending.value)
            accept(snapshot);
          return;
        }
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  }
  async function loadSettings(force = false) {
    if (force) {
      const task = writes
        .catch(() => {})
        .then(async () => {
          pending.value = null;
          await refresh();
        });
      writes = task;
      await task;
    } else if (!isLoaded.value) await refresh();
  }
  async function persist(reconcile = false) {
    const command = pending.value!;
    saving.value = true;
    ++epoch;
    try {
      const receipt = await client.save(clone(command));
      pending.value = null;
      accept({ settings: command.settings, revision: receipt.revision });
      // An uncertain request may already have been superseded while its reply was lost.
      if (reconcile) {
        try {
          accept(await client.read());
        } catch (error) {
          report(error);
        }
      }
      return receipt;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (
        code &&
        [
          "CHAT_SETTINGS_CONFLICT",
          "CHAT_SETTINGS_INVALID",
          "CHAT_SETTINGS_OPERATION_CONFLICT",
        ].includes(code)
      )
        pending.value = null;
      throw error;
    } finally {
      saving.value = false;
      if (reread && !pending.value) {
        reread = false;
        void refresh().catch(report);
      }
    }
  }
  function submit(
    build: (current: ChatSettings) => ChatSettings,
    expectedRevision?: string
  ) {
    const task = writes
      .catch(() => {})
      .then(async () => {
        await loadSettings();
        let next = normalizeChatSettings(build(clone(settings.value)));
        if (pending.value) {
          const same =
            JSON.stringify(next) === JSON.stringify(pending.value.settings) &&
            (expectedRevision === undefined ||
              expectedRevision === pending.value.expectedRevision);
          const receipt = await persist(true);
          if (same) return receipt;
          next = normalizeChatSettings(build(clone(settings.value)));
        }
        pending.value = {
          operationId: crypto.randomUUID(),
          expectedRevision: expectedRevision ?? revision.value!,
          settings: clone(next),
        };
        return persist();
      });
    writes = task;
    return task;
  }
  function updateSettings(
    updates: ChatSettingsUpdate,
    expectedRevision?: string
  ) {
    const input = clone(updates);
    return submit(
      (current) => mergeContextDefaults(current, input) as ChatSettings,
      expectedRevision
    );
  }
  return {
    settings,
    revision,
    isLoaded,
    saving,
    pending,
    refresh,
    loadSettings,
    saveSettings: (expectedRevision?: string) => {
      const next = clone(settings.value);
      return submit(() => next, expectedRevision);
    },
    // 完整表单允许清除选图和独立构图；合并局部偏好会把已删的键补回来。
    saveDraft: (draft: ChatSettings, expectedRevision: string) => {
      const next = clone(draft);
      return submit(() => next, expectedRevision);
    },
    updateSettings,
    resetSettings: (expectedRevision?: string) =>
      submit(() => clone(DEFAULT_SETTINGS), expectedRevision),
    saveInputToolbarLayout: (
      layout: InputToolbarLayout,
      expectedRevision?: string
    ) => {
      const next = normalizeInputToolbarLayout(layout);
      return submit(
        (current) => ({
          ...current,
          uiPreferences: { ...current.uiPreferences, inputToolbar: next },
        }),
        expectedRevision
      );
    },
    saveMessageToolbarLayout: (
      layout: MessageToolbarLayout,
      expectedRevision?: string
    ) => {
      const next = normalizeMessageToolbarLayout(layout);
      return submit(
        (current) => ({
          ...current,
          uiPreferences: { ...current.uiPreferences, messageToolbar: next },
        }),
        expectedRevision
      );
    },
  };
}
