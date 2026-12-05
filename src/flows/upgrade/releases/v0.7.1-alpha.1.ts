// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import body from "./v0.7.1-alpha.1.md?raw";
import type { ReleaseNoteManifest } from "../types";

export const releaseNoteV071Alpha1: ReleaseNoteManifest = {
  version: "0.7.1-alpha.1",
  revision: 1,
  channel: "prerelease",
  title: "长会话阅读、上下文缓存分析与长文本附件",
  summary:
    "改善长会话和流式内容的显示，新增紧凑布局、提问导航、实际请求变化与缓存分析。支持长文本附件、长图切分和动态注入位置，并扩展代码格式化。",
  publishedAt: "2026-11-02",
  body,
  highlights: [
    "长会话按阅读区域加载，紧凑布局支持按提问导航",
    "实际请求可对比变化位置、内容来源和缓存用量",
    "长文本可转为附件，竖向长截图支持自动切分",
    "预设支持按最后一条用户、助手或当前消息定位注入",
    "代码格式化增加内置 PHP 引擎及 Rust、C/C++ 支持",
  ],
  unknownBaselinePolicy: "show-current",
};
