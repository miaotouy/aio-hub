// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { AgentAsset, AssetGroup } from "../agents/types";
export const AGENT_ASSET_DESCRIPTION_TOOL = "agent-asset-descriptions";
export const DEFAULT_ASSET_DESCRIPTION_PROMPT = `为当前资产生成一句简短中文描述，帮助用户和智能体识别、搜索并选用它。
根据实际内容和资产类型突出主要内容与可辨识特征：图片关注主体、场景、动作及关键文字；音频关注音乐的节奏、乐器和氛围、音效特征或语音主题；视频关注画面、动作、事件和声音；文档关注主题、用途与关键信息。
分组信息仅作使用场景参考，文件名仅作辅助线索，以实际内容为依据。直接输出一句描述，尽量控制在 60 字以内。`;

export interface AssetDescriptionSettings {
  prompt: string;
}
export interface AssetDescriptionSettingsSnapshot {
  config: AssetDescriptionSettings;
  revision: string;
}
export interface AssetDescriptionSettingsSave {
  operationId: string;
  expectedRevision: string;
  config: AssetDescriptionSettings;
}
export type DescriptionMediaType = "image" | "audio" | "video" | "document";
export const ASSET_DESCRIPTION_TYPE_LABELS: Record<
  DescriptionMediaType,
  string
> = { image: "图片", audio: "音频", video: "视频", document: "文档" };
export interface AssetDescriptionBinding {
  type: DescriptionMediaType;
  label: string;
  modelLabel: string;
  error?: string;
}
export interface AssetDescriptionBatch {
  agentId: string;
  assets: Pick<
    AgentAsset,
    "id" | "path" | "filename" | "type" | "mimeType" | "group"
  >[];
  groups: Pick<AssetGroup, "id" | "displayName" | "description">[];
}
export interface AssetDescriptionResult {
  index: number;
  assetId?: string;
  filename?: string;
  status: "pending" | "running" | "succeeded" | "failed";
  description?: string;
  error?: string;
}
export interface AssetDescriptionBatchResult {
  jobs: AssetDescriptionResult[];
}
export function normalizeAssetDescriptionSettings(
  raw: unknown,
  full = false
): AssetDescriptionSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw Error("描述生成设置格式无效");
  const v = raw as Record<string, unknown>;
  if (
    full &&
    (Object.keys(v).some((k) => k !== "prompt") || v.prompt === undefined)
  )
    throw Error("描述生成设置字段无效");
  const prompt =
    v.prompt === undefined ? DEFAULT_ASSET_DESCRIPTION_PROMPT : v.prompt;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 4000)
    throw Error("请输入 1 至 4000 字的描述提示词");
  return { prompt: prompt.trim() };
}
