// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { SubAgentTaskSnapshot } from "@/shared/runtime/sub-agents";
import type { BackgroundTaskLinkSnapshot } from "@/services/background-tasks/types";

type ToolCall = NonNullable<
  NonNullable<ChatMessageNode["metadata"]>["toolCall"]
>;

export interface TaskLink {
  title?: string;
  taskId: string;
  childSessionId: string;
  snapshot?: BackgroundTaskLinkSnapshot;
}

function isLinkSnapshot(
  candidate: Record<string, unknown>
): candidate is Record<string, unknown> & BackgroundTaskLinkSnapshot {
  const hasAgent = (value: unknown): boolean =>
    typeof value === "object" &&
    value !== null &&
    typeof (value as { kind?: unknown }).kind === "string";
  return (
    typeof candidate.state === "string" &&
    hasAgent(candidate.callerAgent) &&
    hasAgent(candidate.targetAgent)
  );
}

/** 只认执行器写入的结构化关系。历史回执可能只保留两个 ID。 */
export function taskLink(call: ToolCall): TaskLink | undefined {
  const candidate = call.resultMetadata?.backgroundTask as
    Record<string, unknown> | undefined;
  if (
    typeof candidate?.taskId !== "string" ||
    !candidate.taskId.trim() ||
    typeof candidate.childSessionId !== "string" ||
    !candidate.childSessionId.trim()
  )
    return;
  const request = call.rawArgs?.message;
  return {
    taskId: candidate.taskId,
    childSessionId: candidate.childSessionId,
    title:
      typeof request === "string"
        ? request.trim().split(/\r?\n/, 1)[0]
        : undefined,
    snapshot: isLinkSnapshot(candidate) ? candidate : undefined,
  };
}

export function dispatchCalls(message: ChatMessageNode) {
  const meta = message.metadata;
  if (message.role !== "tool" || meta?.isCompressionNode) return [];
  return meta?.toolCalls?.length
    ? meta.toolCalls
    : meta?.toolCall
      ? [meta.toolCall]
      : [];
}

export function hasDispatch(message: ChatMessageNode) {
  return message.role === "tool" && dispatchCalls(message).some(taskLink);
}

export function dispatchLinks(message: ChatMessageNode) {
  const links = new Map<string, TaskLink>();
  for (const call of dispatchCalls(message)) {
    const link = taskLink(call);
    if (link) links.set(link.taskId, link);
  }
  return links;
}

export function resolveDispatch(link: TaskLink, live?: SubAgentTaskSnapshot) {
  if (live && live.childSessionId === link.childSessionId) {
    return {
      ...live,
      title: live.requestPreview?.trim() || link.title,
      live: true as const,
    };
  }
  if (link.snapshot) {
    return {
      ...link.snapshot,
      title: link.title,
      recentActivity: [],
      live: false as const,
    };
  }
}
