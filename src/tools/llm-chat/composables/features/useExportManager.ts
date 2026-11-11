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

import { formatVirtualAttachments } from "../../utils/virtualAttachments";
/**
 * 导出管理 Composable
 * 提供当前阅读路径的 Markdown 导出
 */

import type {
  ChatSessionDetail,
  ChatSessionIndex,
  ChatMessageNode,
} from "../../types";
import { createModuleLogger } from "@/utils/logger";
import { formatDateTime } from "@/utils/time";
import { backendChatAttachmentTextClient } from "@/services/backend-chat-attachment-text-client";
import { getCurrentScope, onScopeDispose } from "vue";
import type { Asset } from "@/types/asset-management";

const logger = createModuleLogger("llm-chat/export-manager");

/** 委派指令仍是 user role，阅读型导出用来源名称标出实际发送者。 */
const getOriginAgentName = (node: ChatMessageNode): string | null => {
  const origin = node.metadata?.origin;
  if (origin?.kind !== "agent") return null;
  return origin.actorDisplayName || origin.actorName || origin.actorId || null;
};

export function useExportManager() {
  const pending = new Set<string>();
  let stopped = false;
  if (getCurrentScope())
    onScopeDispose(() => {
      stopped = true;
      for (const requestId of pending)
        void backendChatAttachmentTextClient.cancel(requestId).catch(() => {});
    });
  const readAttachmentText = async (
    assets: Asset[],
    modelId?: string,
    profileId?: string,
    signal?: AbortSignal
  ) => {
    signal?.throwIfAborted();
    if (stopped) throw new Error("导出窗口已关闭");
    const requestId = crypto.randomUUID();
    pending.add(requestId);
    const cancel = () => {
      void backendChatAttachmentTextClient.cancel(requestId).catch(() => {});
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const result = await backendChatAttachmentTextClient.read({
        requestId,
        assetIds: [...new Set(assets.map((asset) => asset.id))],
        purpose: "export",
        modelId: modelId || undefined,
        profileId: profileId || undefined,
      });
      signal?.throwIfAborted();
      return result.texts;
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    } finally {
      pending.delete(requestId);
      signal?.removeEventListener("abort", cancel);
    }
  };

  /**
   * 导出当前会话为 Markdown
   */
  const exportSessionAsMarkdown = async (
    index: ChatSessionIndex | null,
    detail: ChatSessionDetail | null,
    currentActivePath: ChatMessageNode[]
  ): Promise<string> => {
    if (!index || !detail) {
      logger.warn("导出失败：会话不存在或详情未加载");
      return "";
    }

    const lines: string[] = [
      `# 对话记录: ${index.name}`,
      "",
      `会话创建：${formatDateTime(index.createdAt, "yyyy-MM-dd HH:mm:ss")}`,
      `最后更新：${formatDateTime(index.updatedAt, "yyyy-MM-dd HH:mm:ss")}`,
      "",
      "---",
      "",
    ];

    // 收集活动路径中被压缩隐藏的节点 ID
    const hiddenNodeIds = new Set<string>();
    currentActivePath.forEach((node) => {
      if (
        node.metadata?.isCompressionNode &&
        node.metadata.compressedNodeIds &&
        node.isEnabled !== false
      ) {
        node.metadata.compressedNodeIds.forEach((id) => hiddenNodeIds.add(id));
      }
    });

    // 使用传入的活动路径（包括禁用节点，以便用户看到完整历史）
    for (const node of currentActivePath) {
      if (node.role === "system") continue; // 跳过系统根节点
      if (hiddenNodeIds.has(node.id)) continue; // 跳过被压缩隐藏的节点

      const role =
        getOriginAgentName(node) ||
        (node.role === "user"
          ? node.metadata?.origin?.actorDisplayName ||
            node.metadata?.userProfileDisplayName ||
            node.metadata?.userProfileName ||
            "用户"
          : "助手");
      const nameStr = node.name ? ` - ${node.name}` : "";
      const time = node.timestamp
        ? formatDateTime(node.timestamp, "HH:mm:ss")
        : "";

      lines.push(`## ${role}${nameStr} (${time})`);
      lines.push("");

      let messageContent =
        node.content + formatVirtualAttachments(node.virtualAttachments);
      // 解析附件并替换占位符/追加内容
      if (node.attachments && node.attachments.length > 0) {
        const resolved = await readAttachmentText(
          node.attachments,
          node.metadata?.modelId || "",
          node.metadata?.profileId || ""
        );

        const textAttachmentsMap = new Map<string, string>();
        const claimedAssetIds = new Set<string>();

        resolved.forEach((r) => {
          if (r.content) {
            textAttachmentsMap.set(r.assetId, r.content);
          }
        });

        // 1. 替换占位符 【file::assetId】
        const placeholderRegex = /【file::([a-zA-Z0-9_-]+)】/g;
        messageContent = messageContent.replace(
          placeholderRegex,
          (match, assetId) => {
            const textContent = textAttachmentsMap.get(assetId);
            if (textContent) {
              claimedAssetIds.add(assetId);
              return textContent;
            }
            return match;
          }
        );

        // 2. 追加未被占位符认领的转写内容
        const unclaimedTexts: string[] = [];
        resolved.forEach((r) => {
          if (r.content && !claimedAssetIds.has(r.assetId)) {
            unclaimedTexts.push(r.content);
          }
        });

        if (unclaimedTexts.length > 0) {
          messageContent += "\n" + unclaimedTexts.join("\n");
        }
      }

      lines.push(messageContent);
      lines.push("");

      if (node.metadata?.usage) {
        const usage = node.metadata.usage;
        lines.push(
          `*Token 使用: ${usage.totalTokens} (输入: ${usage.promptTokens}, 输出: ${usage.completionTokens})*`
        );
        lines.push("");
      }

      if (node.metadata?.error) {
        lines.push(`**错误**: ${node.metadata.error}`);
        lines.push("");
      }
    }

    logger.info("导出会话为 Markdown", { sessionId: index.id });
    return lines.join("\n");
  };

  return { exportSessionAsMarkdown };
}
