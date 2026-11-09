// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolMethodDescriptor } from "../runtime/tools";
export const distilleryToolMethods = [
  {
    name: "fetchPage",
    displayName: "提取网页正文",
    agentCallable: true,
    description:
      "统一网页提取入口。可选本地 HTTP、浏览器、Jina 或 DeepSeek；未指定时继承偏好设置。DeepSeek 仅输出 Markdown，云端引擎按服务商规则计费。",
    parameters: [
      {
        name: "url",
        type: "string",
        description: "完整的 HTTP/HTTPS 网页地址",
        required: true,
      },
      {
        name: "engine",
        type: "'fast' | 'smart' | 'jina' | 'deepseek'",
        description: "提取引擎，默认使用偏好设置",
        required: false,
      },
      {
        name: "format",
        type: "'markdown' | 'text' | 'html' | 'json'",
        description: "输出格式，默认使用引擎兼容的偏好格式",
        required: false,
      },
      {
        name: "cleanMode",
        type: "boolean",
        description: "去除 Markdown 链接，未提供时继承偏好设置",
        required: false,
      },
      {
        name: "allowBrowserFallback",
        type: "boolean",
        description: "快速模式遇到动态页面时允许本地浏览器回退，默认开启",
        required: false,
      },
    ],
    returnType: "string",
  },
  {
    name: "searchWeb",
    displayName: "搜索网页",
    agentCallable: true,
    description:
      "使用 DeepSeek 搜索网页，返回带来源的摘要。支持 site:、-site:、lang:、after:、before: 和精确短语。搜索按调用次数计费。",
    parameters: [
      {
        name: "query",
        type: "string",
        description: "搜索词，1～128 个 Unicode 字符",
        required: true,
      },
      {
        name: "count",
        type: "number",
        description: "结果条数，1～50，默认 10",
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
        description: "触发搜索的原始问题，最多 128 个字符",
        required: false,
      },
      {
        name: "localization",
        type: "string",
        description: "用于结果本地化的 IP 地址，可选",
        required: false,
      },
    ],
    returnType: "string",
  },
  {
    name: "quickFetch",
    displayName: "快速获取网页内容",
    description:
      "优先通过 HTTP 获取网页正文，适用于静态页面、博客和 API；动态页面可回退到本地浏览器。",
    agentCallable: true,
    parameters: [
      {
        name: "url",
        type: "string",
        description: "目标网页的完整 URL",
        required: true,
      },
      {
        name: "format",
        type: "'markdown' | 'text' | 'html' | 'json'",
        description: "输出格式，未提供时继承偏好设置",
        required: false,
      },
      {
        name: "cleanMode",
        type: "boolean",
        description:
          "纯净模式：过滤掉所有链接，只保留纯文本内容。适用于链接过多影响阅读的场景",
        required: false,
      },
    ],
    returnType: "string",
  },
  {
    name: "smartExtract",
    displayName: "智能提取网页内容",
    description:
      "启动真实浏览器渲染页面。适用于 SPA、动态内容、需要登录的页面。支持等待特定元素加载。",
    agentCallable: true,
    parameters: [
      {
        name: "url",
        type: "string",
        description: "目标网页的完整 URL",
        required: true,
      },
      {
        name: "waitFor",
        type: "string",
        description: "等待该 CSS 选择器匹配的元素出现后再进行提取",
        required: false,
      },
      {
        name: "cleanMode",
        type: "boolean",
        description:
          "纯净模式：过滤掉所有链接，只保留纯文本内容。适用于链接过多影响阅读的场景",
        required: false,
      },
    ],
    returnType: "string",
  },
  {
    name: "jinaFetch",
    displayName: "Jina 云端网页提炼",
    description:
      "使用 Jina Reader 云端高精度引擎将目标网页转换为极简干净的 Markdown。免浏览器开销，适合抓取公开文档、博客、技术文章与学术资料。",
    agentCallable: true,
    parameters: [
      {
        name: "url",
        type: "string",
        description: "目标网页的完整 URL",
        required: true,
      },
      {
        name: "format",
        type: "'markdown' | 'text' | 'html' | 'json'",
        description: "输出格式，未提供时继承偏好设置",
        required: false,
      },
      {
        name: "cleanMode",
        type: "boolean",
        description:
          "纯净模式：过滤掉所有链接，只保留纯文本内容。适用于链接过多影响阅读的场景",
        required: false,
      },
    ],
    returnType: "string",
  },
] satisfies ToolMethodDescriptor[];
