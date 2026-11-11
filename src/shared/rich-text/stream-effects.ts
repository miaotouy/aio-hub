// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export const STREAM_EFFECT_OPTIONS = [
  { value: "none", label: "关闭", description: "保留基础节点入场动画。" },
  {
    value: "stardust",
    label: "星屑扫入 · 轻盈",
    description: "细光带伴随小星点与菱形，轻轻散开。",
  },
  {
    value: "stardust-vivid",
    label: "星屑扫入 · 华丽",
    description: "更丰富的星点与菱形，飞散轨迹更鲜明。",
  },
  {
    value: "geometric",
    label: "几何碎片",
    description: "斜切线带出三角碎片，旋转后向两侧散开。",
  },
  {
    value: "petals",
    label: "花瓣轻舞",
    description: "柔和花瓣打着旋飘过文字，沿弧线缓缓落下。",
  },
  {
    value: "scan",
    label: "全息扫描",
    description: "扫描线、定位角标与像素点组合入场。",
  },
  {
    value: "ink",
    label: "水墨晕染",
    description: "柔软墨团扩散，细小墨滴从文字边缘散去。",
  },
] as const;
export type StreamEffect = (typeof STREAM_EFFECT_OPTIONS)[number]["value"];
export type AnimatedStreamEffect = Exclude<StreamEffect, "none">;
