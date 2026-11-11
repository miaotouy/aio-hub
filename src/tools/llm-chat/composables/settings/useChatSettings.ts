// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { listen } from "@/platform/native/events";
import { backendChatSettingsClient } from "@/services/backend-chat-settings-client";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { mergeInputToolbarLayout } from "../../../../shared/chat/input-toolbar";
import { createChatSettingsState } from "./chat-settings-state";
const errors = createModuleErrorHandler("useChatSettings");
const report = (error: unknown) => errors.handle(error, { showToUser: false });
const state = createChatSettingsState(
  {
    async read() {
      const snapshot = await backendChatSettingsClient.read();
      if (snapshot.legacy) {
        try {
          const legacy = JSON.parse(
            localStorage.getItem("chat-input-settings") ?? "null"
          );
          if (legacy)
            snapshot.settings.uiPreferences.inputToolbar =
              mergeInputToolbarLayout(snapshot.legacy.inputToolbar, legacy);
        } catch {
          /* Saved global settings remain available when local preferences are unreadable. */
        }
      }
      return snapshot;
    },
    save: (command) => backendChatSettingsClient.save(command),
  },
  report
);
let listening = false;
/** Every window observes the shared owner directly; window drafts and reading state stay local. */
export function useChatSettings() {
  if (!listening) {
    listening = true;
    void listen("chat-settings://changed", () => {
      void state.refresh().catch(report);
    })
      .catch((error) => {
        listening = false;
        report(error);
      })
      .finally(() => {
        void state.loadSettings().catch(report);
      });
  }
  return state;
}
