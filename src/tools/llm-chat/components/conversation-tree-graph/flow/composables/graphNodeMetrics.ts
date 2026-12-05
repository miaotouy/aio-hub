// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

/**
 * 树图卡片尺寸随正文长度浮动：短消息保持紧凑，长内容获得更宽的行宽和更多预览行，
 * 避免固定宽度把不同体量的消息裁成同样大小的卡片。
 */
export const GRAPH_NODE_WIDTH_MIN = 264;
export const GRAPH_NODE_WIDTH_MAX = 448;
const GRAPH_NODE_ASSISTANT_WIDTH_MIN = 360;
const GRAPH_NODE_ASSISTANT_WIDTH_MAX = 560;

/** 分组卡片要容纳过程条与分段列表，基准宽度不低于该值。 */
export const GRAPH_NODE_GROUP_WIDTH_MIN = 448;

/** 正文达到该长度后不再继续加宽。 */
const GRAPH_NODE_WIDTH_FULL_LENGTH = 1600;
const GRAPH_NODE_COMPACT_SCALE = 0.86;

/**
 * 由正文长度估算卡片基准宽度（舒适密度）。
 */
export function estimateGraphNodeWidth(
  textLength: number,
  role?: string
): number {
  const min =
    role === "assistant"
      ? GRAPH_NODE_ASSISTANT_WIDTH_MIN
      : GRAPH_NODE_WIDTH_MIN;
  const max =
    role === "assistant"
      ? GRAPH_NODE_ASSISTANT_WIDTH_MAX
      : GRAPH_NODE_WIDTH_MAX;
  const ratio =
    Math.min(Math.max(textLength, 0), GRAPH_NODE_WIDTH_FULL_LENGTH) /
    GRAPH_NODE_WIDTH_FULL_LENGTH;
  return Math.round(min + ratio * (max - min));
}

/**
 * 卡片实际渲染宽度，宽度与预览行数共用同一基准。
 */
export function resolveGraphNodeWidth(
  nodeWidth: number | undefined,
  compact: boolean
): number {
  const base = nodeWidth ?? GRAPH_NODE_WIDTH_MIN;
  return compact ? Math.round(base * GRAPH_NODE_COMPACT_SCALE) : base;
}

/**
 * 预览行数随卡片宽度增长，宽卡片不会只排几行短行。
 */
export function resolveGraphPreviewLines(
  nodeWidth: number | undefined,
  compact: boolean
): number {
  const width = resolveGraphNodeWidth(nodeWidth, compact);
  const lines = Math.round(width / (compact ? 70 : 44));
  return compact
    ? Math.min(Math.max(lines, 3), 5)
    : Math.min(Math.max(lines, 4), 8);
}
