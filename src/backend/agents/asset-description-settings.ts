// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { JsonSettingsRepository } from "../storage/json-document";
import { normalizeAssetDescriptionSettings } from "../../shared/runtime/agent-asset-descriptions";

export class AssetDescriptionSettingsRepository extends JsonSettingsRepository<
  ReturnType<typeof normalizeAssetDescriptionSettings>
> {
  constructor(root: string, changed?: () => void) {
    super({
      root,
      file: "agent-manager/asset-description.json",
      code: "ASSET_DESCRIPTION_SETTINGS",
      label: "描述生成设置",
      normalize: normalizeAssetDescriptionSettings,
      changed,
    });
  }
}
