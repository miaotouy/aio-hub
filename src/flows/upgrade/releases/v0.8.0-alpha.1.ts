// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import body from "./v0.8.0-alpha.1.md?raw";
import type { ReleaseNoteManifest } from "../types";

export const releaseNoteV080Alpha1: ReleaseNoteManifest = {
  version: "0.8.0-alpha.1",
  revision: 1,
  channel: "prerelease",
  title: "桌面共享后台、整轮聊天过程与智能体工作流",
  summary:
    "聊天和工具任务由共享后台执行，新增整轮过程折叠、分支排队与插话、上下文主动压缩。智能体支持原生工具、子会话导航和媒体生成，调用记录增加数据看板与导出。升级前请备份数据目录。",
  publishedAt: "2026-12-02",
  body,
  highlights: [
    "聊天和工具任务在后台执行，多窗口共享保存和任务状态",
    "紧凑布局可折叠整轮过程，支持分支草稿、排队和工具后插话",
    "Agent 可主动压缩上下文，自动压缩支持百分比阈值",
    "接通原生及混合工具调用、技能绑定和子会话导航",
    "Agent 可生成图片、视频、语音和音乐，并引用聊天图片继续改图",
    "调用记录提供数据看板、用量排行、速度统计和文件导出",
  ],
  unknownBaselinePolicy: "show-current",
};
