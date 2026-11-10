// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { listen } from "@/platform/native/events";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
import { createVersionedSettingsState } from "@/services/versioned-settings-state";
import {
  DEFAULT_ASSET_DESCRIPTION_PROMPT,
  type AssetDescriptionSettingsSnapshot,
  type AssetDescriptionSettingsSave,
} from "@/shared/runtime/agent-asset-descriptions";
import { createModuleErrorHandler } from "@/utils/errorHandler";
export { DEFAULT_ASSET_DESCRIPTION_PROMPT } from "@/shared/runtime/agent-asset-descriptions";
const errors = createModuleErrorHandler("agent-manager/description-settings");
export function createAssetDescriptionSettingsEditor() {
  const state = createVersionedSettingsState(
    () => ({ prompt: DEFAULT_ASSET_DESCRIPTION_PROMPT }),
    {
      read: () =>
        backgroundJsRuntimeBridge.call<AssetDescriptionSettingsSnapshot>(
          "assetDescriptionSettings.read",
          null
        ),
      save: (command: AssetDescriptionSettingsSave) =>
        backgroundJsRuntimeBridge.call<{ revision: string }>(
          "assetDescriptionSettings.save",
          JSON.parse(JSON.stringify(command))
        ),
    },
    (error) => errors.handle(error, { showToUser: false }),
    "描述生成设置"
  );
  let stopped = false,
    dispose: (() => void) | undefined;
  void listen("tool-settings://changed", () => {
    void state.refresh();
  }).then(
    (unlisten) => {
      if (stopped) unlisten();
      else dispose = unlisten;
    },
    (error) => errors.handle(error, { showToUser: false })
  );
  return {
    ...state,
    stop() {
      stopped = true;
      state.stop();
      dispose?.();
    },
  };
}
