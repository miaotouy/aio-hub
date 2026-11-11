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
 * 异步任务上下文处理器
 *
 * 在构建发送给 LLM 的上下文时，自动检测工具调用节点中的异步任务，
 * 通过注入的任务读取端口获取后台保存态，并根据状态动态替换或增强节点内容。
 *
 * 这是 Tool Calling 异步任务系统的关键组件，实现了"动态上下文注入"机制。
 */

import { BUILTIN_CONTEXT_PROCESSORS } from "../../../../shared/chat/pipeline/processor-catalogue";
import type {
  ContextProcessor,
  PipelineContext,
} from "../../../../tools/llm-chat/types/pipeline";
import { extractTaskId } from "../../../../shared/tool-calling/task-id-extractor";

import type { AsyncTaskProcessorPorts } from "../../../../tools/llm-chat/core/pipeline/service-ports";

/** Original processor with execution-owned host services. */
export function createAsyncTaskProcessor({
  logger,
  getTasks,
  resolveAsset,
}: AsyncTaskProcessorPorts) {
  /**
   * 根据任务状态生成替换内容
   */
  function generateReplacementContent(
    taskId: string,
    status: string,
    result?: string,
    error?: string,
    progress?: number,
    progressMessage?: string
  ): string {
    switch (status) {
      case "completed":
        // 任务完成：返回实际结果
        if (result) {
          return `任务已完成。结果：\n${result}`;
        }
        return "任务已完成。";

      case "running":
        // 任务运行中：附加进度信息
        const progressInfo: any = {
          type: "async_task",
          taskId,
          status: "running",
          message: "任务执行中",
        };

        if (progress !== undefined) {
          progressInfo.progress = progress;
          progressInfo.message = `任务执行中，当前进度 ${progress}%`;
        }

        if (progressMessage) {
          progressInfo.progressMessage = progressMessage;
        }

        return JSON.stringify(progressInfo, null, 2);

      case "failed":
        // 任务失败：附加错误信息
        return JSON.stringify(
          {
            type: "async_task",
            taskId,
            status: "failed",
            error: error || "任务执行失败",
            message: "任务执行失败，请查看错误信息",
          },
          null,
          2
        );

      case "cancelled":
        return JSON.stringify(
          {
            type: "async_task",
            taskId,
            status: "cancelled",
            message: "任务已被取消",
          },
          null,
          2
        );

      case "interrupted":
        return JSON.stringify(
          {
            type: "async_task",
            taskId,
            status: "interrupted",
            message: "任务因应用重启而中断",
          },
          null,
          2
        );

      case "pending":
        return JSON.stringify(
          {
            type: "async_task",
            taskId,
            status: "pending",
            message: "任务等待执行中",
          },
          null,
          2
        );

      default:
        // 未知状态，保持原样
        return JSON.stringify(
          {
            type: "async_task",
            taskId,
            status,
            message: "任务状态未知",
          },
          null,
          2
        );
    }
  }

  /**
   * 异步任务上下文处理器
   */
  const asyncTaskProcessor: ContextProcessor = {
    ...BUILTIN_CONTEXT_PROCESSORS.asyncTaskProcessor,
    execute: async (context: PipelineContext) => {
      const asyncTaskStore = getTasks();
      if (!asyncTaskStore) return;

      let processedCount = 0;
      let replacedCount = 0;

      // 遍历所有消息，查找包含 taskId 的工具调用节点
      for (const msg of context.messages) {
        // 只处理 tool 角色的消息
        if ((msg._historyRole ?? msg.role) !== "tool") {
          continue;
        }

        // 提取内容字符串
        let contentStr: string;
        if (typeof msg.content === "string") {
          contentStr = msg.content;
        } else if (Array.isArray(msg.content)) {
          // 如果是多模态内容，只处理文本部分
          const textParts = msg.content.filter((part) => part.type === "text");
          if (textParts.length === 0) continue;
          contentStr = textParts.map((part) => (part as any).text).join("\n");
        } else {
          continue;
        }

        // 尝试提取 taskId
        const taskId = extractTaskId(contentStr);
        if (!taskId) {
          continue;
        }

        processedCount++;

        // 从 Store 获取最新任务状态
        const task = await asyncTaskStore.getTask(taskId);
        if (!task) {
          logger.debug("未找到任务", { taskId });
          continue;
        }

        logger.debug("检测到异步任务", {
          taskId,
          status: task.status,
          progress: task.progress,
          hasResult: !!task.result,
        });

        // 根据任务状态生成替换内容
        const replacementContent = generateReplacementContent(
          taskId,
          task.status,
          task.result,
          task.error,
          task.progress,
          task.progressMessage
        );

        // 替换消息内容
        msg.content = replacementContent;
        replacedCount++;

        // 如果任务完成且有关联资产，注入到 attachments
        if (
          task.status === "completed" &&
          task.resultAssetIds &&
          task.resultAssetIds.length > 0
        ) {
          logger.debug("任务包含关联资产", {
            taskId,
            assetCount: task.resultAssetIds.length,
          });

          if (resolveAsset) {
            const attachments = (msg._attachments ??= []);
            for (const id of new Set(task.resultAssetIds)) {
              if (attachments.some((asset) => asset.id === id)) continue;
              const asset = await resolveAsset(id);
              if (asset) attachments.push(asset);
              else logger.warn("任务关联资产已移除", { taskId, assetId: id });
            }
          }
          // Compatibility consumers can still inspect the referenced IDs.
          const existingAssetIds =
            context.sharedData.get("asyncTaskAssetIds") || [];
          context.sharedData.set("asyncTaskAssetIds", [
            ...existingAssetIds,
            ...task.resultAssetIds,
          ]);
        }

        logger.info("已更新异步任务节点内容", {
          taskId,
          status: task.status,
          contentLength: replacementContent.length,
        });
      }

      if (processedCount > 0) {
        const message = `检测到 ${processedCount} 个异步任务节点，已更新 ${replacedCount} 个`;
        logger.info(message);
        context.logs.push({
          processorId: "async-task-processor",
          level: "info",
          message,
          details: { processedCount, replacedCount },
        });
      }
    },
  };
  return asyncTaskProcessor;
}
