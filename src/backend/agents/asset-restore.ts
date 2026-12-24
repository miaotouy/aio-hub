// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { relativeApplicationPath } from "../../background-runtime/host/application-files";
import {
  agentResourceReferences,
  type AgentResourceChange,
} from "../../shared/agents/resource-references";
import {
  AGENT_ASSET_MAX_BYTES,
  type AgentAssetRestoreFile,
} from "../../shared/runtime/agent-assets";
import { ToolRuntimeError } from "../tools/types";
function invalid(message = "导入资产清单无效，请重新选择导入包"): never {
  throw new ToolRuntimeError("AGENT_ASSET_INVALID", message);
}
export function validateAgentRestoreInput(
  config: unknown,
  files: unknown
): asserts files is AgentAssetRestoreFile[] {
  if (
    !config ||
    typeof config !== "object" ||
    Array.isArray(config) ||
    Buffer.byteLength(JSON.stringify(config)) > 8 * 1024 * 1024
  )
    invalid("导入配置需为 8 MiB 以内的对象");
  if (!Array.isArray(files) || files.length > 4096) invalid();
  const paths = new Set<string>();
  let offset = 0;
  for (const file of files) {
    if (
      !file ||
      typeof file !== "object" ||
      Array.isArray(file) ||
      Object.keys(file).some((k) => !["path", "offset", "size"].includes(k))
    )
      invalid();
    let safe: string;
    try {
      safe = relativeApplicationPath(file.path);
    } catch {
      invalid("资产路径无效：" + String(file.path).slice(0, 256));
    }
    const key = safe.normalize("NFC").toLowerCase();
    if (
      paths.has(key) ||
      file.offset !== offset ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      file.size > AGENT_ASSET_MAX_BYTES
    )
      invalid();
    paths.add(key);
    offset += file.size;
    if (offset > AGENT_ASSET_MAX_BYTES)
      invalid("导入资产总量需在 256 MiB 以内");
  }
  for (const name of paths) {
    let prefix = "";
    for (const part of name.split("/").slice(0, -1)) {
      prefix = prefix ? prefix + "/" + part : part;
      if (paths.has(prefix)) invalid("导入资产的文件与目录重名");
    }
  }
}
/** A fresh batch namespace leaves every previous private resource intact until configuration is saved. */
export function prepareAgentAssetRestore(
  config: object,
  files: AgentAssetRestoreFile[],
  bytes: Uint8Array,
  agentId: string,
  directory: string
) {
  const expected = files.reduce((n, f) => n + f.size, 0);
  if (expected !== bytes.byteLength) invalid("上传的资产内容与清单长度不一致");
  const byPath = new Map(files.map((file) => [file.path, file]));
  const bySlot = new Map<string, Uint8Array>();
  const entries = new Map<string, Uint8Array>(),
    changes: AgentResourceChange[] = [];
  let references: ReturnType<typeof agentResourceReferences>;
  try {
    references = agentResourceReferences(config);
  } catch {
    invalid("导入资产引用较多，请先精简资源");
  }
  for (const ref of references) {
    const original = ref.value.replace(/\\/g, "/");
    // Only matching archive members become local resources. External references and prose remain unchanged.
    const member = byPath.get(original) ?? byPath.get("assets/" + original);
    if (!member) continue;
    const relative = directory + "/" + member.path;
    const data = bytes.subarray(member.offset, member.offset + member.size);
    entries.set(member.path, data);
    bySlot.set(ref.slot, data);
    changes.push({
      slot: ref.slot,
      expected: ref.value,
      value: ref.avatar
        ? "appdata://agent-manager/agents/" + agentId + "/" + relative
        : relative,
    });
  }
  if (Buffer.byteLength(JSON.stringify(changes)) > 4 * 1024 * 1024)
    invalid("导入资产引用较多，请先精简资源");
  return { entries, changes, bySlot };
}
