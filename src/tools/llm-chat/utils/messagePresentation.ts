// Copyright 2025-2026 miaotouy(Github@miaotouy)
import { getMessageText } from "../../../shared/chat/content";
import { summarizeContent } from "../../../shared/content-transform";
import { DEFAULT_SETTINGS } from "../../../shared/chat/default-settings";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import { resolveMessageDisplayStatus } from "../../../shared/chat/message-status";

export interface MessageNavigationPoint {
  id: string;
  anchorNodeId: string;
  kind: "user" | "assistant" | "system" | "opening" | "compression";
  label: string;
  startNodeId: string;
  endNodeId: string;
  compression?: { enabled: boolean; compressedNodeIds: string[] };
}
export interface MessagePresentationGroup {
  id: string;
  members: ChatMessageNode[];
  actor: ChatMessageNode;
  activityNode?: ChatMessageNode;
  /** The compact group tail owns one indicator, including gaps between calls. */
  loopActive?: boolean;
  /** Physical list tracks after process folding; members retain source statistics. */
  slotIds?: string[];
}
export interface MessagePresentationRow {
  index: number;
  groupId: string;
  first: boolean;
  last: boolean;
  grouped: boolean;
  layoutKey: string;
}

export function boundary(message: ChatMessageNode) {
  const m = message.metadata;
  return !!(
    m?.isCompressionNode ||
    m?.isPresetDisplay ||
    m?.isGreeting ||
    message.knowledgeReference ||
    m?.knowledgeReferenceUserMessageId
  );
}
export function actorKey(
  message: ChatMessageNode,
  responseActor?: ChatMessageNode
) {
  const m = message.metadata;
  // Older VCP segments omitted the original actor's names and origin.
  const inherited =
    m?.vcpResponse?.requestId &&
    m.vcpResponse.requestId === responseActor?.metadata?.vcpResponse?.requestId
      ? responseActor.metadata
      : undefined;
  const o = m?.origin ?? inherited?.origin;
  return JSON.stringify([
    m?.agentId,
    m?.agentDisplayName ??
      m?.agentName ??
      inherited?.agentDisplayName ??
      inherited?.agentName,
    m?.modelId ?? m?.modelName,
    m?.profileId ?? m?.profileName,
    o?.kind,
    o?.actorId,
    o?.channel,
    o?.taskId,
    o?.parentTaskId,
  ]);
}
export function ownsTool(
  group: MessagePresentationGroup,
  tool: ChatMessageNode,
  requests: ReadonlySet<string>,
  responses: ReadonlyMap<string, ChatMessageNode>
) {
  const m = tool.metadata;
  if (m?.knowledgeReferenceRequestId) return false;
  const o = m?.origin;
  const a = group.actor.metadata?.origin;
  if (o && (o.taskId !== a?.taskId || o.channel !== a?.channel)) return false;
  const ids = [
    m?.toolCall?.requestId,
    ...(m?.toolCalls ?? []).map((t) => t.requestId),
  ].filter(Boolean);
  return (
    (!!m?.vcpResponse?.requestId && responses.has(m.vcpResponse.requestId)) ||
    ids.some((id) => requests.has(id!))
  );
}
export function isQuestion(message: ChatMessageNode) {
  if (
    message.role !== "user" ||
    message.metadata?.isPresetDisplay ||
    message.metadata?.isCompressionNode ||
    message.metadata?.isGreeting
  )
    return false;
  const origin = message.metadata?.origin;
  return (
    !origin ||
    (origin.kind === "user" &&
      (origin.channel === "main_chat" ||
        origin.channel === "user_intervention"))
  );
}
const summaryCache = new WeakMap<
  ChatMessageNode,
  { source: string; limit: number; text: string }
>();
function messageLabel(message: ChatMessageNode, limit: number) {
  const source = getMessageText(message);
  let cached = summaryCache.get(message);
  if (!cached || cached.source !== source || cached.limit !== limit) {
    cached = { source, limit, text: summarizeContent(source, limit) };
    summaryCache.set(message, cached);
  }
  const label =
    cached.text ||
    message.attachments
      ?.map((a) => a.name)
      .filter(Boolean)
      .join("、") ||
    {
      user: "用户消息",
      assistant: message.metadata?.toolCallsRequested?.length
        ? "工具调用"
        : "助手回复",
      system: "系统消息",
      tool: "工具结果",
    }[message.role];
  if (label.length <= limit) return label;
  let end = 0;
  let count = 0;
  for (const char of label) {
    if (count === limit) return label.slice(0, end) + "…";
    end += char.length;
    count++;
  }
  return label;
}

/** 展示投影保留源节点身份；分组只表达身份连续性，不能充当执行轮次。 */
export function projectMessagePresentation(
  messages: ChatMessageNode[],
  compact: boolean,
  joinTools = true,
  previewLength = DEFAULT_SETTINGS.uiPreferences.navigatorPreviewLength
) {
  const groups: MessagePresentationGroup[] = [];
  // Index only the current identity group; long tool loops otherwise scan all
  // preceding steps again for every tool result and VCP continuation.
  const requests = new Set<string>();
  const responses = new Map<string, ChatMessageNode>();
  for (const message of messages) {
    const previous = groups[groups.length - 1];
    const last = previous?.members[previous.members.length - 1];
    let join = false;
    if (compact && previous && last && !boundary(message) && !boundary(last)) {
      if (message.role === "assistant" && previous.actor.role === "assistant") {
        const responseActor = message.metadata?.vcpResponse?.requestId
          ? responses.get(message.metadata.vcpResponse.requestId)
          : undefined;
        join =
          message.parentId === last.id &&
          actorKey(message, responseActor) === actorKey(previous.actor);
      } else if (
        message.role === "tool" &&
        previous.actor.role === "assistant"
      ) {
        join =
          joinTools &&
          message.parentId === last.id &&
          ownsTool(previous, message, requests, responses);
      } else if (message.role === "user" && last.role === "user") {
        join =
          isQuestion(message) &&
          isQuestion(last) &&
          message.parentId === last.id &&
          message.metadata?.userProfileId === last.metadata?.userProfileId &&
          JSON.stringify(message.metadata?.origin) ===
            JSON.stringify(last.metadata?.origin);
      }
    }
    if (join) previous!.members.push(message);
    else {
      groups.push({ id: message.id, actor: message, members: [message] });
      requests.clear();
      responses.clear();
    }
    if (message.role === "assistant") {
      for (const call of message.metadata?.toolCallsRequested ?? [])
        requests.add(call.requestId);
      const responseId = message.metadata?.vcpResponse?.requestId;
      if (responseId && !responses.has(responseId))
        responses.set(responseId, message);
    }
  }
  const rows = new Map<string, MessagePresentationRow>();
  const groupById = new Map(groups.map((group) => [group.id, group]));
  for (const group of groups) {
    group.activityNode = [...group.members].reverse().find((member) => {
      const status = resolveMessageDisplayStatus(member);
      return (
        status === "generating" || status === "waiting" || status === "queued"
      );
    });
    group.members.forEach((member, i) => {
      const first = i === 0;
      const last = i === group.members.length - 1;
      const grouped = compact && group.members.length > 1;
      rows.set(member.id, {
        index: rows.size,
        groupId: group.id,
        first,
        last,
        grouped,
        layoutKey: JSON.stringify([
          compact,
          first,
          last,
          grouped,
          compact && first && group.activityNode
            ? [
                group.activityNode.id,
                resolveMessageDisplayStatus(group.activityNode),
              ]
            : null,
          compact && grouped && last
            ? group.members.map((m) => [
                m.id,
                m.metadata?.contentTokens,
                m.metadata?.usage,
                m.metadata?.tokensPerSecond,
                m.metadata?.requestEndTime,
              ])
            : null,
        ]),
      });
    });
  }
  const navigationPoints: MessageNavigationPoint[] = [];
  const navigationByNodeId = new Map<string, number>();
  let ownerIndex = -1;
  for (const message of messages) {
    const row = rows.get(message.id)!;
    const compression = message.metadata?.isCompressionNode;
    const question = compact
      ? isQuestion(message) && row.first
      : message.role !== "tool";
    if (compression || question || ownerIndex < 0) {
      const opening = !compression && !question;
      navigationPoints.push({
        id: message.id,
        anchorNodeId: message.id,
        kind: compression
          ? "compression"
          : opening
            ? "opening"
            : (message.role as "user" | "assistant" | "system"),
        label: compression
          ? `上下文压缩 · ${message.metadata?.originalMessageCount || 0} 条消息${message.isEnabled === false ? " · 已停用" : ""}`
          : opening
            ? "开场消息"
            : messageLabel(message, previewLength),
        startNodeId: message.id,
        endNodeId: message.id,
        ...(compression
          ? {
              compression: {
                enabled: message.isEnabled !== false,
                compressedNodeIds: message.metadata?.compressedNodeIds ?? [],
              },
            }
          : {}),
      });
      if (!compression) ownerIndex = navigationPoints.length - 1;
    }
    // 摘要拥有自己的入口，后续回复继续归属原提问。
    const index = compression ? navigationPoints.length - 1 : ownerIndex;
    if (index >= 0) {
      navigationPoints[index].endNodeId = message.id;
      navigationByNodeId.set(message.id, index);
    }
  }
  return { groups, groupById, rows, navigationPoints, navigationByNodeId };
}

/** 仅派生刻度；滚动展开历史无需重新生成正文分组与行布局。 */
export function foldMessageNavigation(
  points: MessageNavigationPoint[],
  crossedCompressionIds: ReadonlySet<string>
) {
  const foldedBy = new Map<string, string>();
  // 从新到旧处理，让外层摘要接管被它隐藏的摘要及其历史。
  for (let i = points.length - 1; i >= 0; i--) {
    const point = points[i];
    if (
      point.compression?.enabled &&
      (!crossedCompressionIds.has(point.id) || foldedBy.has(point.anchorNodeId))
    ) {
      const owner = foldedBy.get(point.anchorNodeId) ?? point.id;
      for (const id of point.compression.compressedNodeIds) {
        if (!foldedBy.has(id)) foldedBy.set(id, owner);
      }
    }
  }
  const visiblePoints = points.filter(
    (point) => !foldedBy.has(point.anchorNodeId)
  );
  const visibleIndices = new Map(
    visiblePoints.map((point, index) => [point.id, index])
  );
  const indices = points.map(
    (point) =>
      visibleIndices.get(foldedBy.get(point.anchorNodeId) ?? point.id) ?? 0
  );
  return { points: visiblePoints, indices };
}
