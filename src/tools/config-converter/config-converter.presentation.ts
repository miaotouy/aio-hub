// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { ConfigConverterIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "配置转换器",
  runMode: "any",
  path: "/config-converter",
  icon: markRaw(ConfigConverterIcon),
  component: () => import("./ConfigConverter.vue"),
  description:
    "支持 JSON, YAML, TOML, INI, XML, .env 格式的语法级互转与批量处理",
  category: ["文本处理"],
  version: "1.0.0",
};

export default {
  id: "config-converter",
  toolConfig,
} satisfies ToolPresentation;
