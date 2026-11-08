// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { onScopeDispose } from "vue";
import { listen } from "@/platform/native/events";
import { backendToolsClient } from "@/services/backend-tools-client";
import { createVersionedSettingsState } from "@/services/versioned-settings-state";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { ToolArguments } from "@/shared/runtime/tools";
import type { ToolSettingField } from "@/shared/runtime/tool-settings";
const errors = createModuleErrorHandler("tools/settings");
export function useBackendToolSettings(
  toolId: string,
  hasLocalDraft: () => boolean = () => false
) {
  const state = createVersionedSettingsState(
    (): {
      settings: ToolArguments;
      fields: ToolSettingField[];
      schemaRevision: string;
    } => ({ settings: {}, fields: [], schemaRevision: "" }),
    {
      async read() {
        const value = await backendToolsClient.getToolSettings(toolId);
        return {
          revision: value.revision,
          config: {
            settings: value.settings,
            fields: value.fields,
            schemaRevision: value.schemaRevision,
          },
        };
      },
      async save(command) {
        const value = await backendToolsClient.saveToolSettings({
          toolId,
          expectedRevision: command.expectedRevision,
          schemaRevision: command.config.schemaRevision,
          settings: command.config.settings,
        });
        return { revision: value.revision };
      },
    },
    (error) => errors.handle(error, { showToUser: false }),
    "工具配置",
    hasLocalDraft
  );
  let stopped = false;
  const stops: Array<() => void> = [];
  const listening = Promise.all(
    ["tool-settings://changed", "vcp-runtime://changed"].map(async (event) => {
      try {
        const stop = await listen(event, () => {
          void state.refresh();
        });
        if (stopped) stop();
        else stops.push(stop);
      } catch (error) {
        errors.handle(error, { showToUser: false });
      }
    })
  );
  onScopeDispose(() => {
    stopped = true;
    stops.forEach((stop) => stop());
    state.stop();
  });
  return {
    ...state,
    async initialize() {
      await listening;
      return state.refresh();
    },
  };
}
