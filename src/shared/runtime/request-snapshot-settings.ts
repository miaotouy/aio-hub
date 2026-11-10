// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export interface RequestSnapshotSettings {
  enabled: boolean;
  saveTextPreview: boolean;
}
export const defaultRequestSnapshotSettings = (): RequestSnapshotSettings => ({
  enabled: true,
  saveTextPreview: false,
});
export function normalizeRequestSnapshotSettings(
  value: unknown,
  full = false
): RequestSnapshotSettings {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("请求记录设置需要对象");
  const fields = value as Record<string, unknown>;
  const defaults = defaultRequestSnapshotSettings();
  if (
    full &&
    Object.keys(fields).some(
      (key) => !Object.prototype.hasOwnProperty.call(defaults, key)
    )
  )
    throw Error("请求记录设置包含未知字段");
  for (const key of Object.keys(
    defaults
  ) as (keyof RequestSnapshotSettings)[]) {
    if (fields[key] === undefined && !full) continue;
    if (typeof fields[key] !== "boolean") throw Error("请求记录设置字段无效");
    defaults[key] = fields[key];
  }
  return defaults;
}
export interface RequestSnapshotSettingsSnapshot {
  config: RequestSnapshotSettings;
  revision: string;
}
export interface RequestSnapshotSettingsSave {
  operationId: string;
  expectedRevision: string;
  config: RequestSnapshotSettings;
}
export interface RequestSnapshotSettingsRpc {
  "snapshotSettings.read": {
    params: null;
    result: RequestSnapshotSettingsSnapshot;
  };
  "snapshotSettings.save": {
    params: RequestSnapshotSettingsSave;
    result: { revision: string };
  };
}
export const REQUEST_SNAPSHOT_SETTINGS_EVENT =
  "request-snapshot-settings://changed";
export function createRequestSnapshotSettingsClient(transport: {
  call<M extends keyof RequestSnapshotSettingsRpc>(
    method: M,
    payload: RequestSnapshotSettingsRpc[M]["params"]
  ): Promise<RequestSnapshotSettingsRpc[M]["result"]>;
}) {
  return {
    read: () => transport.call("snapshotSettings.read", null),
    save: (command: RequestSnapshotSettingsSave) =>
      transport.call("snapshotSettings.save", command),
  };
}
