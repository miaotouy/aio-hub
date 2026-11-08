// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export function assertCanvasId(id: unknown): asserts id is string {
  if (typeof id !== "string" || !/^cp_\d{8}_[A-Za-z0-9_-]{6}$/.test(id))
    throw new Error("画布标识无效，请重新选择项目");
}
/** Portable names shared by editors and the filesystem owner. */
export function normalizeCanvasRelativePath(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 4096)
    throw new Error("请提供画布内的相对文件路径");
  const parts = value.replace(/\\/g, "/").split("/");
  if (
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        /[\\:<>"|?*\x00-\x1f]/.test(part) ||
        /[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) ||
        part.toLowerCase() === ".git" ||
        part.toLowerCase() === ".canvas.json"
    )
  )
    throw new Error("文件路径包含保留名称或越界片段，请选择画布内的文件");
  return parts.join("/");
}
