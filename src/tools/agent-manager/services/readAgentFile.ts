// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import JSZip from "jszip";
import yaml from "js-yaml";
import { isAgentExportType } from "@/shared/agents/exchange-format";
import { parsePngMetadata } from "@/utils/pngMetadataReader";
import {
  isCharacterCard,
  type SillyTavernCharacterCard,
} from "@/tools/llm-chat/services/sillyTavernParser";
import type { AgentExportFile } from "../types/agentImportExport";

function tavernCard(card: SillyTavernCharacterCard, avatar?: ArrayBuffer) {
  const version =
    card.spec === "chara_card_v3"
      ? " V3"
      : card.spec === "chara_card_v2"
        ? " V2"
        : "";
  return {
    source: "silly-tavern" as const,
    sourceLabel: `SillyTavern${version}`,
    card,
    avatar,
  };
}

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
  if (name.endsWith(".png")) {
    const bytes = await file.arrayBuffer();
    const { aioBundle, stCharacter } = await parsePngMetadata(bytes);
    if (
      aioBundle?.type === "AIO_Agent_Bundle" &&
      aioBundle.compressed &&
      aioBundle.data
    ) {
      return readArchive(
        Uint8Array.from(atob(aioBundle.data), (c) => c.charCodeAt(0)),
        file.name
      );
    }
    if (isAgentExportType(aioBundle?.type)) {
      return {
        source: "aio" as const,
        sourceLabel: "AIO Hub",
        data: aioBundle as AgentExportFile,
      };
    }
    if (stCharacter && isCharacterCard(stCharacter))
      return tavernCard(stCharacter, bytes);
    return null;
  }
  if (name.endsWith(".json")) {
    const data = JSON.parse(await file.text());
    if (data && isCharacterCard(data)) return tavernCard(data);
    if (!isAgentExportType(data?.type))
      return { source: "other-json" as const, data: data as unknown };
    return {
      source: "aio" as const,
      sourceLabel: "AIO Hub",
      data: data as AgentExportFile,
    };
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
