// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LocationQueryRaw } from "vue-router";

export const channelManagerPath = "/channel-manager";
export const channelTabs = [
  {
    id: "llm-service",
    label: "模型渠道",
    document: "user-guide/settings/llm-service.md",
  },
  {
    id: "ocr-service",
    label: "OCR 渠道",
    document: "user-guide/settings/ocr-service.md",
  },
  {
    id: "model-metadata",
    label: "模型元数据",
    document: "user-guide/settings/model-metadata.md",
  },
] as const;
export type ChannelTab = (typeof channelTabs)[number]["id"];

export function isChannelTab(value: unknown): value is ChannelTab {
  return channelTabs.some(({ id }) => id === value);
}

export function channelLocation(tab: ChannelTab, query: LocationQueryRaw = {}) {
  return { path: channelManagerPath, query: { ...query, tab } };
}
