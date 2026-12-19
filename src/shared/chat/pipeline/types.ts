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

import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "@/shared/chat/session";
import type { UserProfile } from "@/shared/user-profiles/types";
import type { ProcessableMessage } from "@/shared/chat/context";
import type { ModelCapabilities } from "@/types/llm-profiles";
import type { ChatAgent } from "@/shared/agents/types";
import type { ChatSettings } from "@/shared/chat/types/settings";

export interface PipelineContext {
  /** Execution-owner cancellation, shared by all processors and the model request. */
  readonly signal?: AbortSignal;
  /** Isolated summary assembly skips dynamic retrieval and preserves the selected history. */
  readonly purpose?: "compression";

  // --- 核心可变数据 ---
  /**
   * 当前正在构建的消息列表。
   * 处理器可以直接修改此数组（增删改）。
   */
  messages: ProcessableMessage[];

  /** 被动统计延后媒体二进制物化，完整分析和发送沿默认路径执行。 */
  readonly previewPurpose?: "statistics";

  // --- 只读元数据 ---
  readonly index: ChatSessionIndex;
  readonly detail: ChatSessionDetail;
  readonly userProfile?: UserProfile;
  readonly agentConfig: ChatAgent; // 完整的智能体配置
  readonly settings: ChatSettings; // 全局聊天设置
  readonly capabilities?: ModelCapabilities;
  /** The current request target consumes VCP text tool calls upstream. */
  readonly isVcpTextChannel?: boolean;
  /** Model request passes through VCP, independent of tool execution ownership. */
  readonly isVcpRequestChannel?: boolean;
  /** This model request continues the current generation after a tool exchange. */
  readonly toolFollowup?: boolean;
  readonly toolDelivery?: import("../tool-delivery").ChatToolDelivery;
  readonly toolMethods?: import("../../tool-calling/protocol").ToolDefinitionInput[];
  /** Replay compatible native exchanges as protected groups within branch history. */
  readonly nativeToolTurn?: {
    target: import("../types/message").NativeToolReplayTarget;
  };
  readonly timestamp: number;
  onProcessorStart?: (processor: ContextProcessorDescriptor) => void;
  reportPreparation?: (message?: string) => void;

  /** Optional, isolated diagnostic trace around each processor. */
  traceProcessor?: (
    name: string,
    messages: ProcessableMessage[]
  ) => (messages: ProcessableMessage[]) => void;

  // --- 共享黑板 (Shared Blackboard) ---
  /**
   * 用于处理器之间传递临时数据。
   * 例如：图像分析器提取的描述可以存放在这里，供后续的 Prompt 处理器读取。
   */
  sharedData: Map<string, any>;

  // --- 日志记录 ---
  /**
   * 处理器可以记录处理日志，用于调试和可视化展示。
   */
  logs: Array<{
    processorId: string;
    level: "info" | "warn" | "error";
    message: string;
    details?: any;
  }>;
}

export interface ProcessorConfigField {
  key: string;
  label: string;
  type?: "text" | "number" | "boolean" | "select";
  placeholder?: string;
  default?: any;
  options?: { label: string; value: any }[];
}

export interface ContextProcessorDescriptor {
  /** Module-owned configuration entry shown by generic pipeline settings. */
  settingsPath?: string;
  settingsLabel?: string;
  /** 唯一标识符 (例如: 'primary:regex-processor') */
  id: string;

  /** 显示名称 (例如: '正则处理器') */
  name: string;

  /** 描述信息 */
  description: string;

  /**
   * 执行优先级 (数字越小越靠前)
   * 目录提供默认顺序，后台按保存的顺序分配本次执行优先级。
   */
  priority: number;

  /** 图标 (Lucide 图标名或 URL) */
  icon?: string;

  /** 是否为系统核心处理器（主管道始终启用） */
  isCore?: boolean;

  /** 默认启用状态 */
  defaultEnabled?: boolean;

  /**
   * 配置组件 (可选)
   * 如果处理器有自定义配置，可以返回一个 Vue 组件名称
   */
  configComponent?: string;

  /**
   * 配置字段定义 (可选)
   * 用于自动生成简单的配置 UI，无需编写自定义组件
   */
  configFields?: ProcessorConfigField[];
}

export interface ContextProcessor extends ContextProcessorDescriptor {
  /**
   * 核心执行逻辑
   * @param context 管道上下文
   */
  execute(context: PipelineContext): Promise<void>;
}
