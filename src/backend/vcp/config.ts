// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mergedFileMethods } from "../../shared/file-operator/migration";
import { JsonDocumentFile } from "../storage/json-document";
import { ToolRuntimeError } from "../tools/types";
import { canonicalVcpBridgeId } from "../../shared/vcp/agent-contribution";
import {
  defaultVcpConfig,
  defaultVcpDistributedConfig,
  VCP_MESSAGE_TYPES,
  type VcpSettingsConfig,
  type VcpSettingsScope,
} from "../../shared/vcp/settings";
export const VCP_SETTINGS_FILES = {
  connection: "vcp-connector/config.json",
  distributed: "vcp-connector/distributed-config.json",
};
export const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
function fail(): never {
  throw new ToolRuntimeError(
    "VCP_CONFIG_INVALID",
    "VCP 配置格式无效，原文件已保留，请修复后重新加载"
  );
}
/** Full validated projection; legacy/unknown keys remain in the persisted document only. */
export function readVcpConfig<S extends VcpSettingsScope>(
  scope: S,
  raw: unknown,
  full = false
): VcpSettingsConfig[S] {
  if (!object(raw)) fail();
  const defaults =
    scope === "connection" ? defaultVcpConfig() : defaultVcpDistributedConfig();
  if (
    full &&
    (Object.keys(defaults).some((k) => raw[k] === undefined) ||
      Object.keys(raw).some(
        (k) => !Object.prototype.hasOwnProperty.call(defaults, k)
      ))
  )
    fail();
  const value: Record<string, unknown> = {};
  for (const [key, fallback] of Object.entries(defaults)) {
    const v = raw[key] === undefined ? fallback : raw[key];
    if (typeof fallback === "string") {
      if (typeof v !== "string" || v.length > 32768) fail();
    } else if (typeof fallback === "boolean") {
      if (typeof v !== "boolean") fail();
    } else if (Array.isArray(fallback)) {
      if (
        !Array.isArray(v) ||
        v.length > 10000 ||
        v.some((id) => typeof id !== "string" || !id || id.length > 512)
      )
        fail();
    }
    value[key] =
      key === "disabledBridgeToolIds" && Array.isArray(v)
        ? v.map(canonicalVcpBridgeId)
        : structuredClone(v);
  }
  if (scope === "connection") {
    if (
      !Number.isSafeInteger(value.maxHistory) ||
      (value.maxHistory as number) < 1 ||
      (value.maxHistory as number) > 100000
    )
      fail();
    if (!["observer", "distributed", "both"].includes(value.mode as string))
      fail();
    const modes = ["off", "floating", "center", "both"];
    if (
      !modes.includes(value.notificationMode as string) ||
      !object(value.notificationModes) ||
      Object.entries(value.notificationModes).some(
        ([k, v]) =>
          !(VCP_MESSAGE_TYPES as readonly string[]).includes(k) ||
          !modes.includes(v as string)
      )
    )
      fail();
  }
  if (scope === "distributed") {
    const exposed = new Set(value.exposedToolIds as string[]);
    const disabled = new Set(value.disabledToolIds as string[]);
    for (const [name, previous] of Object.entries(mergedFileMethods)) {
      const current = `aio-file-operator:${name}`;
      const old = previous.map((method) => `aio-file-operator:${method}`);
      if (!exposed.has(current) && !disabled.has(current)) {
        if (old.every((key) => exposed.has(key))) exposed.add(current);
        if (old.some((key) => disabled.has(key))) disabled.add(current);
      }
      for (const key of old) {
        exposed.delete(key);
        disabled.delete(key);
      }
    }
    value.exposedToolIds = [...exposed];
    value.disabledToolIds = [...disabled];
  }
  return value as unknown as VcpSettingsConfig[S];
}
/** Execution permissions use the same bounded file queue as settings and restoration. */
export async function readVcpDistributedConfig(root: string) {
  const file = new JsonDocumentFile({
    root,
    file: VCP_SETTINGS_FILES.distributed,
    code: "VCP_CONFIG",
    label: "VCP 权限配置",
    limit: 1024 ** 2,
  });
  try {
    return readVcpConfig("distributed", (await file.read()).value);
  } finally {
    await file.shutdown();
  }
}
