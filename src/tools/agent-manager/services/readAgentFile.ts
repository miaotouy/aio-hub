// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import yaml from "js-yaml";
import { pngCardFormat, jsonCardFormat } from "@/shared/agents/card-format";
import { parsePngMetadata } from "@/utils/pngMetadataReader";
import type { AgentExportFile } from "../types/agentImportExport";

import { agentConfigPaths } from "@/shared/agents/package-paths";

export interface AgentArchive {
  configs: string[];
  members: Map<string, () => Promise<ArrayBuffer>>;
}
export async function readArchiveConfig(
  archive: AgentArchive,
  path: string
): Promise<AgentExportFile> {
  const text = new TextDecoder().decode(await archive.members.get(path)!());
  return /\.json$/i.test(path)
    ? JSON.parse(text)
    : (yaml.load(text) as AgentExportFile);
}
async function openArchive(members: AgentArchive["members"], filename: string) {
  const configs = agentConfigPaths(members.keys());
  if (!configs.length) throw Error(`${filename} 中未找到智能体配置文件`);
  const archive = { members, configs };
  return {
    source: "aio" as const,
    sourceLabel: "AIO Hub",
    data: await readArchiveConfig(archive, configs[0]),
    archive,
  };
}
async function readArchive(bytes: ArrayBuffer | Uint8Array, filename: string) {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(bytes);
  const members: AgentArchive["members"] = new Map();
  zip.forEach((path, entry) => {
    if (!entry.dir) members.set(path, () => entry.async("arraybuffer"));
  });
  return openArchive(members, filename);
}
export interface AgentDirectory {
  name: string;
  members: AgentArchive["members"];
}
export function readAgentDirectory(directory: AgentDirectory) {
  return openArchive(directory.members, directory.name);
}

/** 识别和大厅预检共用格式优先级。这里只读取配置，素材和世界书留到用户选择导入后提取。 */
export async function readAgentFile(file: File) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".zip"))
    return readArchive(await file.arrayBuffer(), file.name);
  if (name.endsWith(".png") || name.endsWith(".json")) {
    const bytes = name.endsWith(".png") ? await file.arrayBuffer() : null;
    const input = bytes
      ? pngCardFormat(await parsePngMetadata(bytes), bytes)
      : jsonCardFormat(JSON.parse(await file.text()));
    if (input?.source === "aio-archive")
      return readArchive(
        Uint8Array.from(atob(input.data), (c) => c.charCodeAt(0)),
        file.name
      );
    if (input?.source === "aio")
      return { ...input, data: input.data as AgentExportFile };
    return input;
  }
  if (/\.ya?ml$/.test(name)) {
    return {
      source: "aio" as const,
      sourceLabel: "AIO Hub",
      data: yaml.load(await file.text()) as AgentExportFile,
    };
  }
  return null;
}
