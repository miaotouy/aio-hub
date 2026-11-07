// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolRegistry } from "@/services/types";
import { backendToolsClient } from "@/services/backend-tools-client";

export default class JsonFormatterRegistry implements ToolRegistry {
  public readonly id = "json-formatter";
  public readonly runMode = "any";
  public readonly name = "JSON 格式化工具";
  public readonly description =
    "提供 JSON 解析、格式化和美化功能，支持文件路径输入和自定义展开层级";
  public readonly defaultSettings = {
    indentSize: 2,
    expandDepth: 3,
    sortKeys: false,
  };

  /**
   * Agent 专用：格式化 JSON 字符串或文件
   * @param args 扁平化参数对象，包含 text, filePath, expandDepth, indentSize
   */
  public async formatJson(args: Record<string, string>): Promise<string> {
    return backendToolsClient.execute<string>(this.id, "formatJson", args);
  }

  /**
   * 获取服务元数据
   */
  public getMetadata() {
    return {
      methods: [
        {
          name: "formatJson",
          displayName: "JSON 格式化",
          agentCallable: true,
          description:
            "格式化 JSON 字符串或文件。支持通过 text 直接传入 JSON 文本，或通过 filePath 指定文件路径自动读取。两者至少提供一个，优先使用 filePath。",
          parameters: [
            {
              name: "text",
              type: "string",
              description: "要格式化的 JSON 字符串（与 filePath 二选一）",
              required: false,
            },
            {
              name: "filePath",
              type: "string",
              description:
                "要读取并格式化的 JSON 文件路径（与 text 二选一，优先使用）",
              required: false,
            },
            {
              name: "expandDepth",
              type: "number",
              description: "展开层级深度（1-10），默认 3",
              required: false,
              defaultValue: 3,
            },
            {
              name: "indentSize",
              type: "number",
              description: "每层缩进空格数，默认 2",
              required: false,
              defaultValue: 2,
            },
          ],
          returnType: "string",
        },
      ],
    };
  }
}
