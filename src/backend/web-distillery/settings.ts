// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { JsonSettingsRepository, dataObject } from "../storage/json-document";
import { normalizeDistillerySettings } from "../../shared/web-distillery/settings";
export class DistillerySettingsRepository extends JsonSettingsRepository<
  ReturnType<typeof normalizeDistillerySettings>
> {
  constructor(root: string, changed?: () => void) {
    super({
      root,
      file: "web-distillery/settings.json",
      code: "DISTILLERY_SETTINGS",
      label: "网页偏好设置",
      limit: 1024 ** 2,
      normalize: normalizeDistillerySettings,
      merge: (value, config) => ({
        ...value,
        ...config,
        version: value.version ?? "1.0.0",
        ...Object.fromEntries(
          (["jina", "deepseek", "network", "extractionRules"] as const).map(
            (key) => [
              key,
              { ...(dataObject(value[key]) ? value[key] : {}), ...config[key] },
            ]
          )
        ),
      }),
      changed,
    });
  }
}
