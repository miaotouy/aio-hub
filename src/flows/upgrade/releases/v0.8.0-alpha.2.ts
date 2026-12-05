// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import body from "./v0.8.0-alpha.2.md?raw";
import type { ReleaseNoteManifest } from "../types";

export const releaseNoteV080Alpha2: ReleaseNoteManifest = {
  version: "0.8.0-alpha.2",
  revision: 1,
  channel: "prerelease",
  title: "后台上下文整理、媒体生成输入配置与渠道兼容",
  summary:
    "本地长任务可在后台整理摘要，支持跟随当前模型或指定摘要模型。新增队列撤回、Markdown 与纯文本复制、媒体模型气泡及规格面板，补齐旧渠道兼容、缓存用量和 VCP 日记卡片。",
  publishedAt: "2026-12-05",
  body,
  highlights: [
    "本地聊天和工具循环可后台整理摘要，保留后续消息并接回原分支",
    "队列消息可撤回修改，回复与继续操作沿用临时模型",
    "消息可复制为 Markdown 或纯文本，导出可选择包含思考",
    "媒体输入区可切换模型和规格，Agent 支持绑定多个媒体模型",
    "兼容旧渠道和 New API，聚合渠道支持按协议偏好选择端点",
    "调用记录展示缓存读写用量，VCP 日记支持卡片与更新对比",
  ],
  unknownBaselinePolicy: "show-current",
};
