// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { listen } from "@/platform/native/events";
import { createVersionedSettingsState } from "@/services/versioned-settings-state";
import { assetSettingsClient } from "@/services/backend-asset-settings-client";
import {
  normalizeAssetSettings,
  type AssetSettingsDomain,
} from "@/shared/runtime/asset-manager-settings";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const errors = createModuleErrorHandler("asset-manager/settings");
/** A mounted view owns its own draft and original retry identity. */
export function createAssetSettingsEditor<D extends AssetSettingsDomain>(
  domain: D
) {
  const state = createVersionedSettingsState(
    () => normalizeAssetSettings(domain, {}),
    assetSettingsClient(domain),
    (error) => errors.handle(error, { showToUser: false }),
    domain === "view" ? "资产视图设置" : "文档转换设置"
  );
  let stopped = false,
    dispose: (() => void) | undefined;
  void listen("asset-settings://changed", () => {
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
      if (stopped) return;
      stopped = true;
      state.stop();
      dispose?.();
    },
  };
}
