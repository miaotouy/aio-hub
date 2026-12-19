// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { ToolArguments, ToolParameter } from "../runtime/tools";

export type { VcpDistributedConfig } from "./settings";

export interface VcpNodeMetadata {
  appVersion: string;
  appMode?: "development" | "release";
}

export interface VcpToolManifest {
  name: string; // 对应 AIO 的 toolId:methodName
  displayName: string; // 用于 UI 显示的友好名称
  description: string;
  /** 工具版本号，用于在 VCP 插件列表中进行版本标识 */
  version?: string;
  parameters: any; // JSON Schema
  pluginType: "tool" | "static" | "service" | "hybridservice";
  entryPoint: {
    script?: string;
    command?: string;
  };
  communication?: {
    protocol: "stdio" | "http" | "direct";
    timeout?: number;
  };
  capabilities?: {
    invocationCommands?: Array<{
      command: string;
      description: string;
      example: string;
    }>;
  };
  isInternal?: boolean; // 是否为内部工具（基础设施）
}

export interface VcpNodeStatus {
  nodeId: string | null;
  status: "disconnected" | "connecting" | "connected" | "error";
  lastHeartbeat?: number;
  exposedTools: VcpToolManifest[];
}

export interface VcpDistributedMessage {
  type:
    | "register_tools"
    | "register_tools_ack"
    | "execute_tool"
    | "cancel_tool"
    | "tool_result"
    | "report_ip"
    | "update_static_placeholders"
    | "get_vcp_manifests"
    | "vcp_manifest_response"
    | "execute_vcp_tool"
    | "vcp_tool_result"
    | "vcp_tool_status"
    | "tool_approval_request"
    | "tool_approval_response"
    | "connection_ack"
    | "assign_node_id";
  data: any;
}

/** VCP -> AIO: 远程工具执行状态（进度更新） */
export interface VcpToolStatusData {
  taskId: string;
  bridgeType: "log" | "info";
  content?: string;
  status?: string;
  progress?: number;
  job_id?: string;
  tool_name?: string;
  [key: string]: any;
}

/** VCP 侧返回的插件清单（来自 VCPToolBridge 插件） */
export interface VcpBridgeManifest {
  name: string; // 插件 ID (e.g. "FileOperator")
  /** 旧版 VCPToolBridge 清单缺少执行类型和时限。 */
  pluginType?: string;
  communication?: { timeout?: number };
  /** false 表示仅供后台调用，旧版清单默认开放。 */
  agentCallable?: boolean;
  displayName: string; // 插件显示名
  description: string; // 插件描述
  /** 插件版本号 */
  version?: string;
  /** 插件配置定义 (映射到 AIO 的 settingsSchema) */
  configSchema?: Record<
    string,
    { type: string; description?: string; default?: any; secret?: boolean }
  >;
  capabilities: {
    invocationCommands: VcpBridgeCommand[];
    contextMacros?: string[];
  };
}

/** VCP 插件暴露的单个命令 */
export interface VcpBridgeCommand {
  command?: string; // 发送给 VCP 插件的 command 参数
  commandIdentifier?: string; // 清单中的唯一方法标识；多个方法可共用一个 command
  displayName?: string; // 显示名称
  description: string; // 命令描述
  shortDescription?: string; // 结构化调用的用途与关键限制
  parameters?: ToolParameter[] | ToolArguments;
  /** 仅影响实际分发，保留原方法名和已保存的绑定。 */
  invocation?:
    | { command: string; injectCommand?: true }
    | { injectCommand: false; command?: never };
  example?: string; // 调用示例
}

/** VCP -> AIO: 清单响应 */
export interface VcpManifestsResponse {
  plugins: VcpBridgeManifest[];
  vcpVersion?: string;
  features?: string[];
}

/** AIO -> VCP: 执行远程工具请求 */
export type ExecuteVcpToolRequest = { requestId: string } & (
  | { toolName: string; toolArgs: Record<string, unknown> }
  | { call: { name: string; arguments: Record<string, unknown> } }
);

/** VCP -> AIO: 远程工具执行结果 */
export interface VcpToolExecutionResult {
  requestId: string;
  status: "success" | "error";
  result?: any;
  error?: string;
}

export interface ExecuteToolRequest {
  requestId: string;
  toolName: string;
  toolArgs: Record<string, any>;
}

export interface ToolResultResponse {
  requestId: string;
  status: "success" | "error";
  result?: any;
  error?: string;
}

export interface ReportIpData {
  localIPs: string[];
  publicIP: string;
  serverName: string;
}

/** VCP -> AIO: 工具调用批准请求 */
export interface VcpToolApprovalRequest {
  requestId: string;
  toolName: string;
  maid: string;
  args: Record<string, any>;
  timestamp: string;
}

/** AIO -> VCP / VCP -> AIO: 工具调用批准响应 */
export interface VcpToolApprovalResponse {
  requestId: string;
  approved: boolean;
}
