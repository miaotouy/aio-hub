// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
import type {
  AssetSettingsDomain,
  AssetSettingsDomains,
  AssetSettingsSnapshot,
  AssetSettingsSave,
} from "@/shared/runtime/asset-manager-settings";
export function assetSettingsClient<D extends AssetSettingsDomain>(domain: D) {
  const suffix = domain === "view" ? "View" : "";
  return {
    read: () =>
      backgroundJsRuntimeBridge.call<
        AssetSettingsSnapshot<AssetSettingsDomains[D]>
      >("assetSettings.read" + suffix, null),
    save: (command: AssetSettingsSave<AssetSettingsDomains[D]>) =>
      backgroundJsRuntimeBridge.call<{ revision: string }>(
        "assetSettings.save" + suffix,
        JSON.parse(JSON.stringify(command))
      ),
  };
}
