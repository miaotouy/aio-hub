// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import body from "./v0.8.0-alpha.4.md?raw";
import type { ReleaseNoteManifest } from "../types";

export const releaseNoteV080Alpha4: ReleaseNoteManifest = {
  version: "0.8.0-alpha.4",
  revision: 1,
  channel: "prerelease",
  title: "智能体工作台、画布工作稿与 ComfyUI 工作流应用",
  summary:
    "LLM 对话可向外部智能体派工，结果回到原分支。Web Canvas 支持跨轮修改和并排对照，媒体生成中心可运行 ComfyUI 工作流、批量制作角色表情。",
  publishedAt: "2026-12-20",
  body,
  highlights: [
    "智能体工作台可跟进 Codex、Claude Code 和 Antigravity 会话",
    "内置角色模板可对照更新，逐条选用指令或另建新版",
    "上下文轨迹可对比实际请求，输入区标出自动压缩位置",
    "历史原生工具调用可单独修改参数，在新分支重新执行",
    "Web Canvas 可并排试用工作稿和已保存项目，再整批接受改动",
    "宫格表情可逐格去底、命名，批量存入角色分组",
  ],
  unknownBaselinePolicy: "show-current",
};
