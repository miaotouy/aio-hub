// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "../../../shared/chat/content";
import { backendChatTokenClient } from "@/services/backend-chat-token-client";
import { useChatStorageSeparated } from "../composables/storage/useChatStorageSeparated";
import { isSessionVolatile } from "../composables/session/useSessionManager";
import { createModuleLogger } from "@/utils/logger";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../shared/chat/session";
const logger = createModuleLogger("llm-chat/token-metadata");
async function update(
  index: ChatSessionIndex,
  detail: ChatSessionDetail,
  nodeId?: string
) {
  if (isSessionVolatile(index.id))
    throw new Error("请先保存会话后再统计消息 Token");
  const storage = useChatStorageSeparated();
  await storage.flushSession(index.id);
  if (detail.repositoryRevision === undefined)
    throw new Error("请先保存会话后再统计消息 Token");
  const result = await backendChatTokenClient.updateMetadata({
    requestId: crypto.randomUUID(),
    sessionId: index.id,
    expectedSessionRevision: detail.repositoryRevision,
    nodeId,
  });
  if (!result.updatedNodeIds.length) return;
  if (!result.snapshot)
    throw new Error("Token 统计已保存，会话已有新版本，请重新加载");
  if (!(await storage.applyRuntimeSession(index, detail, result.snapshot)))
    throw new Error(
      "Token 统计已保存；当前会话有新编辑，请保存或导出后重新加载"
    );
}
export function recalculateNodeTokens(
  index: ChatSessionIndex,
  detail: ChatSessionDetail,
  nodeId: string
) {
  return update(index, detail, nodeId);
}
/** Enrich loaded, saved sessions in order; a damaged historical message does not block startup. */
export async function fillMissingTokenMetadata(
  sessions: { index: ChatSessionIndex; detail: ChatSessionDetail }[]
) {
  for (const { index, detail } of sessions) {
    if (
      isSessionVolatile(index.id) ||
      detail.repositoryRevision === undefined ||
      !Object.values(detail.nodes).some(
        (node) =>
          ["user", "assistant"].includes(node.role) &&
          node.metadata?.contentTokens === undefined &&
          (getMessageText(node) ||
            node.attachments?.length ||
            node.virtualAttachments?.length ||
            node.localMedia?.length)
      )
    )
      continue;
    try {
      await update(index, detail);
    } catch (error) {
      logger.warn("补充消息 Token 元数据失败", { sessionId: index.id, error });
    }
  }
}
