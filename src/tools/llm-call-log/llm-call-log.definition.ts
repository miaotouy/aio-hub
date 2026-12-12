// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "llm-call-log",
  name: "AI 调用日志",
  path: "/llm-call-log",
  description: "查看模型调用、用量趋势与速度统计，支持导出调用记录",
  category: ["AI 工具", "开发工具"],
  version: "1.0.0",
  manual: {
    documents: ["user-guide/tools/llm-call-log.md"],
    keywords: ["调用失败", "渠道回退", "请求日志", "速度统计"],
  },
} satisfies ToolDefinition;
