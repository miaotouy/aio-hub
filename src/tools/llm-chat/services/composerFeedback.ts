// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatSessionDetail } from "@/shared/chat/session";
import { calculateHash } from "@/utils/hash";
import { composerPath } from "@/shared/chat/composer-branch";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const errors = createModuleErrorHandler("llm-chat/composer");

/** Capture before model selection, input validation or a cross-window handoff. */
export async function captureComposer(
  detail: ChatSessionDetail,
  target: string
) {
  return {
    followTail:
      target === detail.activeLeafId &&
      detail.nodes[target]?.childrenIds.length === 0,
    path: await calculateHash(JSON.stringify(composerPath(detail, target))),
  };
}

export function reportSendFailure(error: unknown) {
  const code = (error as { code?: string })?.code;
  if (
    code === "SESSION_REVISION_CONFLICT" ||
    code === "SESSION_DRAFT_CHANGED"
  ) {
    customMessage.warning("会话仍在更新，消息尚未发送。请稍后再发");
  } else if (code === "SESSION_NOT_FOUND") {
    customMessage.warning("原会话已删除，请选择其他会话");
  } else if (
    code === "SESSION_BRANCH_CHANGED" ||
    code === "SESSION_NODE_NOT_FOUND" ||
    code === "SESSION_MENTION_UNAVAILABLE"
  ) {
    customMessage.warning(
      error instanceof Error ? error.message : "请确认发送位置后再发"
    );
  } else {
    errors.handle(error, { showToUser: true });
  }
}
