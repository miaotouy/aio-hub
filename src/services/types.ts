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

/**
 * 工具服务基础接口定义
 *
 * 所有工具服务都应该实现此接口，以确保统一的服务契约。
 */

export interface MethodParameter {
  name: string;
  type: string; // 例如: 'string', 'number', 'GenerateTreeOptions'
  description?: string;
  /** 是否为必填参数，默认为 true */
  required?: boolean;
  defaultValue?: any;
  /** UI 提示，用于指导前端渲染特定的输入组件 (如 'path', 'model', 'textarea', 'json' 等) */
  uiHint?: string;
  /** 当 type 为对象类型时，描述对象的属性 */
  properties?: MethodParameter[];
}

export interface MethodMetadata {
  /** The domain owns confirmation for these methods. */
  approval?: "always";
  requiresVisualPreview?: boolean;
  nativeDirectory?: import("../shared/runtime/tools").NativeDirectoryEntry;
  searchBinding?: import("../shared/runtime/tools").SearchBinding;
  name: string;
  /** 所属工具/插件的显示名称 */
  toolName?: string;
  /** 方法的显示名称，用于 UI 或对外暴露时的友好名称 */
  displayName?: string;
  description?: string;
  parameters: MethodParameter[];
  returnType: string; // 例如: 'Promise<string>', 'void'
  /** 方法调用示例 */
  example?: string;
  bridgeNative?:
    import("../shared/runtime/tools").VcpBridgeNativeDefinition | null;
  /** 是否允许 Agent/LLM 调用此方法，默认 false */
  agentCallable?: boolean;
  /** 是否允许通过 VCP 分布式节点暴露此方法，默认 false */
  distributedExposed?: boolean;
  /** 协议特定配置 */
  protocolConfig?: {
    /** VCP 协议的命令名称映射 */
    vcpCommand?: string;
  };
  /**
   * 方法执行模式
   * - 'sync': 同步执行（默认）
   * - 'async': 异步执行（返回任务 ID）
   */
  executionMode?: "sync" | "async";
  /**
   * 异步任务配置（仅当 executionMode === 'async' 时有效）
   */
  asyncConfig?: {
    /** 是否支持进度汇报 */
    hasProgress?: boolean;
    /** 是否支持中途取消 */
    cancellable?: boolean;
    /** 预估执行时间（秒） */
    estimatedDuration?: number;
  };
}

export interface ServiceMetadata {
  methods: MethodMetadata[];
}

import type { LocalMediaReference } from "@/types/local-media";
import type { AgentKnowledgeAccess } from "@/shared/knowledge/types";

/**
 * 工具调用时的统一上下文环境
 * 同步工具和异步任务均使用此接口，屏蔽底层执行模式差异
 */
export interface ToolContext {
  /** 当前请求的逻辑渠道与模型；渠道切换保留此绑定。 */
  modelBinding?: { profileId: string; modelId: string };
  /** 当前工具调用所属 Agent 的只读权限快照。外部调用缺少该上下文时保持 undefined。 */
  agent?: {
    id: string;
    /** 显式固定调用版本时使用；常规聊天按后台当前已保存配置准入。 */
    repositoryRevision?: number;
    knowledgeAccess?: AgentKnowledgeAccess;
  };
  /** 执行器已批准本次请求的强制安全审批；仅由受信任调用入口设置。 */
  securityApprovalGranted?: boolean;
  /** 当前工具请求 ID，用于业务日志和来源追踪。 */
  requestId?: string;
  /**
   * 状态/进度上报
   * @param message 状态描述文字
   * @param progress 可选的进度百分比（0-100），异步任务模式下会持久化到任务记录
   */
  reportStatus: (message: string, progress?: number) => void;

  /**
   * 执行所有者提供的取消信号；同步 Tool Calling/VCP 调用也会在超时或断线时 abort
   */
  signal?: AbortSignal;

  /**
   * 任务 ID（仅异步任务模式下有值）
   */
  taskId?: string;

  /**
   * 子智能体派发深度（Delegation Depth）。
   * 主会话发起的工具调用未指定时视为 0；子智能体派发下一级子会话时透传 depth + 1，
   * 用于 sub-agent 深度链校验，防范不可控递归。
   */
  delegationDepth?: number;

  /**
   * 是否处于异步任务模式
   * - true：由后台任务运行时管理，进度与取消跟随后台任务生命周期
   * - false：同步阻塞执行，进度仅用于实时 UI 反馈
   */
  isAsync: boolean;
}

/** 工具输出中的可读文本与 VCP 媒体内容块。 */
export type ToolResultContent =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

/** 工具结果携带的本地媒体引用，供发送管道按需读取。 */
export interface ToolResultWithLocalMedia {
  localMedia?: LocalMediaReference[];
}

/** 工具需要把结构化审计信息写入消息元数据时使用的标准返回信封。 */
export interface ToolMethodResult<
  T = unknown,
> extends ToolResultWithLocalMedia {
  result: T;
  executionMetadata: Record<string, unknown>;
}
