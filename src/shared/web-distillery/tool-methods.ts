// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { DEEPSEEK_SEARCH_MAX_CHARS } from "../../llm-apis/adapters/deepseek/tool-protocol";
import type { ToolMethodDescriptor } from "../runtime/tools";
export const distilleryToolMethods = [
  {
    name: "fetchPage",
    displayName: "提取网页正文",
    agentCallable: true,
    description:
      "引擎、格式和清理默认沿用偏好。云端按服务商计费，DeepSeek 仅输出 Markdown。",
    parameters: [
      {
        name: "url",
        type: "string",
        description: "完整 HTTP(S) 地址",
        required: true,
      },
      {
        name: "engine",
        type: "'fast' | 'smart' | 'jina' | 'deepseek'",
        description: "限授权引擎，fast 为本地 HTTP，smart 为浏览器",
        required: false,
      },
      {
        name: "findText",
        type: "string",
        description: "定位标题或原文短语，返回附近正文",
        required: false,
      },
      {
        name: "startOffset",
        type: "number",
        description: "续读或查找的字符偏移，从 0 开始",
        required: false,
      },
      {
        name: "waitFor",
        type: "string",
        description: "浏览器等待的 CSS 选择器",
        required: false,
      },
      {
        name: "format",
        type: "'markdown' | 'text' | 'html' | 'json'",
        required: false,
      },
      {
        name: "cleanMode",
        type: "boolean",
        description: "去除 Markdown 链接",
        required: false,
      },
      {
        name: "allowBrowserFallback",
        type: "boolean",
        description: "fast 遇动态页回退到本地浏览器，默认开",
        required: false,
      },
    ],
    returnType: "string",
  },
  {
    name: "searchWeb",
    searchBinding: {
      source: "网页",
      options: "web",
      query: "query",
      limit: "count",
      hint: `公开检索，按次计费，限 ${DEEPSEEK_SEARCH_MAX_CHARS} 字符，支持 site:，默认 10 条。私有查询留在本地。`,
    },
    displayName: "搜索网页",
    agentCallable: true,
    description:
      "DeepSeek 按次计费，返回带来源的摘要。支持 site:、-site:、lang:、after:、before: 和精确短语。",
    parameters: [
      {
        name: "query",
        type: "string",
        description: `1–${DEEPSEEK_SEARCH_MAX_CHARS} 个 Unicode 字符`,
        required: true,
      },
      {
        name: "count",
        type: "number",
        description: "1–50，默认 10",
        required: false,
      },
      {
        name: "needContent",
        type: "boolean",
        description: "附带网页正文，默认关闭",
        required: false,
      },
      {
        name: "originalQuestion",
        type: "string",
        description: `触发搜索的原始问题，1–${DEEPSEEK_SEARCH_MAX_CHARS} 个 Unicode 字符`,
        required: false,
      },
      {
        name: "localization",
        type: "string",
        description: "本地化用的 IP 地址",
        required: false,
      },
    ],
    returnType: "string",
  },
] satisfies ToolMethodDescriptor[];
