// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Tauri tuple colors use RGBA bytes; Electron hex colors use ARGB. */
export function windowBackgroundColor(value: unknown): string {
  if (typeof value === "string") return value;
  if (
    !Array.isArray(value) ||
    ![3, 4].includes(value.length) ||
    value.some(
      (channel) => !Number.isInteger(channel) || channel < 0 || channel > 255
    )
  )
    throw new TypeError("窗口背景色需为颜色字符串或 RGB/RGBA 字节数组");
  const [r, g, b, a = 255] = value as number[];
  return (
    "#" +
    [a, r, g, b]
      .map((channel) => channel.toString(16).padStart(2, "0"))
      .join("")
  );
}
