// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { readFile, stat } from "@/platform/native/fs";
import { AGENT_ASSET_MAX_BYTES } from "@/shared/runtime/agent-assets";
import { assertAgentExchange } from "@/shared/agents/exchange-format";
import { readAgentFile } from "@/tools/agent-manager/services/readAgentFile";

export interface ChatCharacterCard {
  name: string;
  filename: string;
  format: string;
  file: File;
}

async function inspectCard(
  source: string | File
): Promise<ChatCharacterCard | null> {
  const filename =
    typeof source === "string" ? source.split(/[/\\]/).pop()! : source.name;
  const suffix =
    /\.(png|json)$/i.exec(filename)?.[1].toLowerCase() ??
    /\.agent\.(zip|ya?ml)$/i.exec(filename)?.[1].toLowerCase();
  const mime = typeof source === "string" ? "" : source.type;
  const format =
    suffix ??
    (mime === "image/png"
      ? "png"
      : mime === "application/json"
        ? "json"
        : null);
  if (!format) return null;

  // 选用途时尚未走附件的大小检查，先排除超出角色素材上限的文件。
  const size =
    typeof source === "string" ? (await stat(source)).size : source.size;
  if (!size || size > AGENT_ASSET_MAX_BYTES) return null;
  const file =
    typeof source === "string"
      ? new File([await readFile(source)], filename)
      : source;
  const original = suffix
    ? file
    : new File([file], `${filename || "card"}.${format}`, { type: mime });
  const input = await readAgentFile(original);
  if (!input || input.source === "other-json") return null;
  let name: string;
  if (input.source === "silly-tavern") {
    name = input.card.data?.name ?? input.card.name;
  } else {
    // 多配置归档交给大厅批量导入，聊天入口只识别单份配置。
    if (
      "archive" in input &&
      input.archive &&
      input.archive.configs.length !== 1
    )
      return null;
    assertAgentExchange(input.data);
    const agents = input.data.agents;
    if (
      !agents.every(
        (agent) => typeof agent?.name === "string" && agent.name.trim()
      )
    )
      return null;
    name = agents[0].displayName || agents[0].name;
    if (agents.length > 1) name = `${name} 等 ${agents.length} 个智能体`;
  }
  if (typeof name !== "string" || !name.trim()) return null;
  return {
    name: name.trim(),
    filename: filename || original.name,
    format: `${input.sourceLabel} · ${format.toUpperCase()}`,
    file: original,
  };
}

/** 选择作为附件时直接使用原始批次，保留角色卡与普通文件的交错顺序。 */
export async function splitCharacterCards<T extends string | File>(
  sources: T[]
) {
  const cards: ChatCharacterCard[] = [];
  const ordinary: T[] = [];
  for (const source of sources) {
    const card = await inspectCard(source).catch(() => null);
    if (card) cards.push(card);
    else ordinary.push(source);
  }
  return { cards, ordinary };
}
