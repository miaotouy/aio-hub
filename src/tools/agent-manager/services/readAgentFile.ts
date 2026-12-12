// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import JSZip from "jszip";
import yaml from "js-yaml";
import { pngCardFormat, jsonCardFormat } from "@/shared/agents/card-format";
import { parsePngMetadata } from "@/utils/pngMetadataReader";
import type { AgentExportFile } from "../types/agentImportExport";

async function readArchive(bytes: ArrayBuffer | Uint8Array, filename: string) {
  const zip = await JSZip.loadAsync(bytes);
  const jsonConfigs = zip.file(/\.agent\.json$/);
  const yamlConfigs = zip.file(/\.agent\.(yaml|yml)$/);
  const config = jsonConfigs[0] ?? yamlConfigs[0];
  if (!config) throw new Error(`${filename} 中未找到智能体配置文件`);
  const text = await config.async("text");
  const data: AgentExportFile = config.name.endsWith(".json")
    ? JSON.parse(text)
    : (yaml.load(text) as AgentExportFile);
  return {
    source: "aio" as const,
    sourceLabel: "AIO Hub",
    data,
    archive: {
      zip,
      configPath: config.name,
      configCount: jsonConfigs.length + yamlConfigs.length,
    },
  };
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
