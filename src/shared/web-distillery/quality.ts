// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { RawFetchPayload } from "./types";
/**
 * 检测 quickFetch 结果是否需要自动升级到 smartExtract
 */
export function detectShouldUpgrade(payload: RawFetchPayload): string | null {
  // 1. 反爬 challenge 页面（后端已检测）
  if (payload.isChallengePage) return "反爬验证页面";

  // 2. 状态码异常
  if (payload.statusCode === 403) return "403 禁止访问";
  if (payload.statusCode === 429) return "429 请求过频";

  // 3. SPA 空壳检测
  const htmlLower = payload.html.toLowerCase();
  if (payload.contentLength < 2000 && payload.html.length > 200) {
    if (
      htmlLower.includes('id="app"') ||
      htmlLower.includes('id="root"') ||
      htmlLower.includes('id="__next"') ||
      htmlLower.includes('id="__nuxt"')
    ) {
      return "SPA 空壳页面";
    }
  }

  // 4. 内容极短且文本密度低（大量标签但几乎没有文字）
  const textOnly = payload.html.replace(/<[^>]*>/g, "").trim();
  if (textOnly.length < 100 && payload.html.length > 1000) {
    return "文本密度过低";
  }

  return null;
}
