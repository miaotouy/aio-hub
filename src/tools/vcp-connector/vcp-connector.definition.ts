// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "vcp-connector",
  name: "VCP 连接器",
  path: "/vcp-connector",
  runMode: "main-only",
  description:
    "VCP 分布式连接中心 - 支持跨节点工具共享、RAG 监控及 Agent 消息广播",
  category: ["开发工具", "VCP", "AI 工具"],
  version: "2.2.0",
  manual: { documents: ["user-guide/tools/vcp-connector.md"] },
} satisfies ToolDefinition;
