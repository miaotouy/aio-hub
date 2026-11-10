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
 * 异步任务系统 - 核心类型定义
 *
 * 定义异步任务的元数据、状态、上下文和结果类型
 */

/**
 * 任务状态枚举
 */
export type TaskStatus =
  | "pending" // 等待执行
  | "running" // 执行中
  | "completed" // 已完成
  | "failed" // 失败
  | "cancelled" // 已取消
  | "interrupted"; // 中断（应用重启导致）

/**
 * 异步任务元数据
 */
export interface AsyncTaskMetadata {
  /** 任务唯一 ID */
  taskId: string;

  /** 请求 ID（关联原始 ParsedToolRequest） */
  requestId: string;

  /** 工具 ID */
  toolId: string;

  /** 方法名称 */
  methodName: string;

  /** 完整工具名称（用于显示，例如: tool-calling.testAsyncTask） */
  toolName: string;

  /** 任务参数 */
  args: Record<string, unknown>;

  /** 创建时间 */
  createdAt: number;

  /** 开始执行时间 */
  startedAt?: number;

  /** 完成时间 */
  completedAt?: number;

  /** 任务状态 */
  status: TaskStatus;

  /** 进度（0-100） */
  progress?: number;

  /** 进度描述 */
  progressMessage?: string;

  /** 执行结果（仅 completed 状态） */
  result?: string;

  /** 错误信息（仅 failed/interrupted 状态） */
  error?: string;

  /** 是否可取消 */
  cancellable: boolean;

  /** 重试来源（如果是重试任务） */
  retriedFrom?: string;

  /** 进度日志 */
  progressLogs?: Array<{ timestamp: number; message: string; percent: number }>;

  /** 关联资产 ID 列表（用于多模态产物，如生成的图片、处理后的视频） */
  resultAssetIds?: string[];
}
