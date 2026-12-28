// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
export const shellPalettes = {
  snow: "初雪来信",
  shore: "海岸手记",
  radio: "夜航电台",
} as const;
export type ShellPalette = keyof typeof shellPalettes;

export const railWidths = { expanded: 220, icons: 64, hidden: 0 } as const;
export type RailMode = keyof typeof railWidths;
