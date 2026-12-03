// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { JsonSettingsRepository } from "../storage/json-document";
import {
  defaultRequestSnapshotSettings,
  normalizeRequestSnapshotSettings,
} from "../../shared/runtime/request-snapshot-settings";

export class RequestSnapshotSettingsRepository extends JsonSettingsRepository<
  ReturnType<typeof normalizeRequestSnapshotSettings>
> {
  constructor(root: string, changed?: () => void) {
    super({
      root,
      file: "llm-chat/request-snapshot-settings.json",
      code: "REQUEST_SNAPSHOT_SETTINGS",
      label: "请求记录设置",
      normalize: (value, full) => {
        const config = normalizeRequestSnapshotSettings(value, full);
        // Legacy files persisted the former opt-in defaults. Apply the new
        // defaults until the user saves a choice under the current version.
        const version = (value as { version?: unknown }).version;
        return !full && (version === undefined || version === "1.0.0")
          ? defaultRequestSnapshotSettings()
          : config;
      },
      merge: (value, config) => ({ ...value, ...config, version: "2.0.0" }),
      changed,
    });
  }
}
