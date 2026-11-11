// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { JsonSettingsRepository } from "../storage/json-document";
import { normalizeRequestSnapshotSettings } from "../../shared/runtime/request-snapshot-settings";

export class RequestSnapshotSettingsRepository extends JsonSettingsRepository<
  ReturnType<typeof normalizeRequestSnapshotSettings>
> {
  constructor(root: string, changed?: () => void) {
    super({
      root,
      file: "llm-chat/request-snapshot-settings.json",
      code: "REQUEST_SNAPSHOT_SETTINGS",
      label: "请求记录设置",
      normalize: normalizeRequestSnapshotSettings,
      changed,
    });
  }
}
