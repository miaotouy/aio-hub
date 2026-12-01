// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "config-converter",
  name: "配置转换器",
  runMode: "any",
  path: "/config-converter",
  description:
    "支持 JSON, YAML, TOML, INI, XML, .env 格式的语法级互转与批量处理",
  category: ["文本处理"],
  version: "1.0.0",
} satisfies ToolDefinition;
