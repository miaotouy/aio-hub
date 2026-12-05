// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import body from "./v0.7.1-r.1.md?raw";
import type { ReleaseNoteManifest } from "../types";

export const releaseNoteV071R1: ReleaseNoteManifest = {
  version: "0.7.1-r.1",
  revision: 1,
  channel: "prerelease",
  title: "指定消息压缩、跨模型续写与桌面稳定性修复",
  summary:
    "支持从指定消息压缩当前分支、跨模型续写和按角色导出。改善渠道与 OCR 设置草稿保存，修复 Markdown、工具结果和目录预览，并提供安装版本机调试接管。",
  publishedAt: "2026-11-19",
  body,
  highlights: [
    "从指定消息压缩历史，摘要展开和参与上下文分别控制",
    "切换模型后可续写，对话导出可按角色筛选",
    "渠道和 OCR 设置保存失败时保留草稿供重试",
    "VCP 历史合并提供开关，工具结果采用可读内容块",
    "安装版可手动开启本机调试接管，导出诊断现场",
  ],
  unknownBaselinePolicy: "show-current",
};
