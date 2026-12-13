// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";
import { channelManagerPath, channelTabs, channelLocation } from "./navigation";

export default {
  id: "channel-manager",
  name: "渠道与模型",
  path: channelManagerPath,
  description: "管理模型渠道、云端 OCR 渠道和模型元数据规则",
  searchAliases: [
    "API Key",
    "密钥",
    "DeepSeek",
    "Ollama",
    "LM Studio",
    "OpenAI",
    "Gemini",
    "本地模型",
  ],
  category: ["AI 工具"],
  version: "1.0.0",
  manual: {
    destinations: channelTabs.map(({ id, label, document }) => ({
      id,
      label,
      location: channelLocation(id),
      documents: [document],
    })),
  },
} satisfies ToolDefinition;
