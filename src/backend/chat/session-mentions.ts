// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "../../shared/chat/content";
import {
  activeSessionMentions,
  mentionLabel,
  assignMentionKeys,
  mentionRanges,
  type SessionMentions,
} from "../../shared/chat/session-mentions";
import type { ChatSessionDetail } from "../../shared/chat/session";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import type { ChatMessageInput } from "../../shared/runtime/chat-generation";
import type { SessionRepository } from "./repository";
import { fail, identity } from "./document";
import { executionNodes } from "./execution-nodes";
import { isUserIntentNode } from "../../shared/chat/user-intent";

export const unavailableMentions =
  "当前对话无法读取引用的会话，可切换模型或通过「导出分支 → 复制内容」转发消息。";

/** Resolve before macro expansion. Only a marker present in the submitted text grants access. */
export async function freezeMentions(
  input: ChatMessageInput,
  session: ChatSessionDetail,
  repository: SessionRepository,
  pending: ChatMessageNode[]
): Promise<ChatMessageInput> {
  if (!input.sessionMentions) return input;
  const bindings = activeSessionMentions(input.text, input.sessionMentions);
  const saved: SessionMentions = {};
  for (const [key, entry] of Object.entries(bindings)) {
    identity(entry.sessionId);
    const label = mentionLabel(entry.label);
    const leafId = entry.pinnedLeafId ?? entry.leafId;
    if (session.id === entry.sessionId || !leafId)
      fail(
        "SESSION_MENTION_UNAVAILABLE",
        "请重新选择引用的会话「" + label + "」"
      );
    identity(leafId);
    const source = await repository.get(entry.sessionId);
    if (!source || !Object.hasOwn(source.detail.nodes, leafId))
      fail(
        "SESSION_MENTION_UNAVAILABLE",
        "引用的会话或分支「" + label + "」已失效，请重新选择或移除"
      );
    saved[key] = { sessionId: entry.sessionId, label, leafId };
  }
  const resolved = assignMentionKeys(saved, [
    ...Object.values(session.nodes),
    ...pending,
  ]);
  return {
    ...input,
    text: resolved.rewrite(input.text),
    sessionMentions: resolved.bindings,
  };
}

export function turnInputIds(session: ChatSessionDetail, targetId: string) {
  const path = executionNodes.getNodePath(session, targetId);
  const user = [...path].reverse().find(isUserIntentNode);
  if (!user) return [];
  const ids = user.metadata?.inputNodeIds;
  if (!ids?.length) return [user.id];
  const selected = new Set(ids);
  return path
    .filter(
      (node) =>
        isUserIntentNode(node) && (node.id === user.id || selected.has(node.id))
    )
    .map((node) => node.id);
}

export function turnMentions(
  session: ChatSessionDetail,
  ids: readonly string[]
): SessionMentions {
  const result: SessionMentions = {};
  for (const id of ids) {
    const node = session.nodes[id];
    if (
      !node ||
      node.isEnabled === false ||
      !isUserIntentNode(node) ||
      !node.metadata?.sessionMentions
    )
      continue;
    for (const [key, entry] of Object.entries(
      activeSessionMentions(getMessageText(node), node.metadata.sessionMentions)
    )) {
      if (entry.leafId && entry.sessionId !== session.id) result[key] = entry;
    }
  }
  return result;
}

export async function expandMentionText(
  text: string,
  bindings: SessionMentions | undefined,
  expand: (masked: string) => Promise<string>
) {
  const ranges = mentionRanges(text, bindings);
  if (!ranges.length) return expand(text);
  const nonce = crypto.randomUUID();
  const markers = ranges.map(({ from, to }, i) => ({
    placeholder: "\uE000" + nonce + i + "\uE001",
    value: text.slice(from, to),
  }));
  let masked = text;
  for (let i = ranges.length - 1; i >= 0; i--) {
    const { from, to } = ranges[i];
    masked = masked.slice(0, from) + markers[i].placeholder + masked.slice(to);
  }
  let result = await expand(masked);
  for (const { placeholder, value } of markers) {
    if (!result.includes(placeholder))
      fail(
        "SESSION_MENTION_UNAVAILABLE",
        "宏处理时引用「" + value + "」丢失，请调整输入后重试"
      );
    result = result.replaceAll(placeholder, () => value);
  }
  return result;
}
