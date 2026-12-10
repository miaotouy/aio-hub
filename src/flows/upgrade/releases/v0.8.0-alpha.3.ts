// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import body from "./v0.8.0-alpha.3.md?raw";
import type { ReleaseNoteManifest } from "../types";

export const releaseNoteV080Alpha3: ReleaseNoteManifest = {
  version: "0.8.0-alpha.3",
  revision: 1,
  channel: "prerelease",
  title: "上下文分析、对话树图与视频压缩预估",
  summary:
    "上下文分析可查看压缩图、切片和逐项用量。对话树图支持紧凑布局与跨分支搜索，媒体画廊可恢复生成参数，FFmpeg 工具可预估视频输出体积。",
  publishedAt: "2026-12-10",
  body,
  highlights: [
    "上下文分析可预览压缩图、长图切片和 PDF 转图，查看消息与工具的用量",
    "对话树图可将连续回复与工具过程成组，跨分支搜索可直接定位消息",
    "媒体画廊可恢复原生成参数和参考素材，也可将结果发送到对话",
    "FFmpeg 工具会显示输出分辨率和预计文件大小，预计增大时会提示",
    "智能体可主动搜索、读取和更新已绑定的思绪集",
    "VCP 连接器可在内置窗口打开管理面板，本机服务支持可选自动登录",
  ],
  unknownBaselinePolicy: "show-current",
};
