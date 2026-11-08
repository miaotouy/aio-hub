// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { applicationPath } from "../../background-runtime/host/application-files";
import { ToolRuntimeError } from "../tools/types";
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
    value[key] = structuredClone(v);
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
  return value as unknown as VcpSettingsConfig[S];
}
/** Bounded, strict read shared by settings and execution-time policy checks. */
export async function readVcpDocument(
  root: string,
  scope: VcpSettingsScope,
  signal?: AbortSignal
): Promise<{ raw: string | null; value: Record<string, unknown> }> {
  signal?.throwIfAborted();
  const relative = VCP_SETTINGS_FILES[scope];
  let file;
  try {
    file = await fs.open(await applicationPath(root, relative), "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { raw: null, value: {} };
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024) fail();
    const bytes = Buffer.alloc(1024 * 1024 + 1);
    let size = 0;
    while (size < bytes.length) {
      signal?.throwIfAborted();
      const read = await file.read(bytes, size, bytes.length - size, null);
      if (!read.bytesRead) break;
      size += read.bytesRead;
    }
    if (size > 1024 * 1024) fail();
    let raw: string, value: unknown;
    try {
      raw = new TextDecoder("utf-8", { fatal: true }).decode(
        bytes.subarray(0, size)
      );
      value = JSON.parse(raw.replace(/^\uFEFF/, ""));
    } catch {
      fail();
    }
    if (!object(value)) fail();
    readVcpConfig(scope, value);
    await applicationPath(root, relative);
    signal?.throwIfAborted();
    return { raw, value };
  } finally {
    await file.close();
  }
}
export async function readVcpDistributedConfig(root: string) {
  return readVcpConfig(
    "distributed",
    (await readVcpDocument(root, "distributed")).value
  );
}
