// Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { ParsedToolRequest } from "@/shared/tool-calling/types";
import type { ToolApproval } from "@/shared/runtime/tools";

export type QueuePanelAction =
  "remove" | "restore" | "interject" | "wait" | "start";
type PendingBranch = NonNullable<ChatGenerationSnapshot["pendingBranch"]>;
export type QueuePanelRun = Pick<
  ChatGenerationSnapshot,
  "id" | "status" | "awaitingStart" | "error"
> & {
  pendingBranch?: Pick<
    PendingBranch,
    | "claimed"
    | "interject"
    | "localHandoff"
    | "remoteHandoff"
    | "stopUnconfirmed"
  > & {
    entries: Array<{
      preview: string;
      user: Pick<ChatMessageNode, "id" | "attachments" | "virtualAttachments">;
    }>;
  };
};
export interface ApprovalPanelRequest {
  id: string;
  externalId?: string;
  expiresAt: number | null;
  request: ParsedToolRequest;
  approval?: Pick<ToolApproval, "details">;
}
