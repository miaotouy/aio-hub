// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { VcpToolManifest } from "./distributed";
export const BUILTIN_VCP_TOOLS: VcpToolManifest[] = [
  {
    name: "internal_request_file",
    displayName: "内置文件请求器",
    isInternal: true,
    version: "1.0.0",
    description: "请求 AIO 节点上的文件内容 (Base64)",
    pluginType: "hybridservice",
    entryPoint: {
      script: "internal_request_file.js",
    },
    communication: {
      protocol: "direct",
      timeout: 120000,
    },
    parameters: {
      type: "object",
      properties: {
        fileUrl: {
          type: "string",
          description: "本机文件的 file:// URL",
        },
      },
      required: ["fileUrl"],
    },
  },
];
