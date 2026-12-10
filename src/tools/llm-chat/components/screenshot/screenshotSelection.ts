// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { projectMessagePresentation } from "../../utils/messagePresentation";

/** Default to the focused display group and its preceding group. */
export function resolveScreenshotInitialRange(
  messages: ChatMessageNode[],
  focusId?: string,
  continuous = false,
  joinTools = true
): [number, number] {
  if (!messages.length) return [0, -1];
  const focus = messages.findIndex((message) => message.id === focusId);
  const end = focus >= 0 ? focus : messages.length - 1;
  if (!continuous) return [Math.max(0, end - 1), end];
  const { groups } = projectMessagePresentation(messages, true, joinTools);
  const groupIndex = groups.findIndex((group) =>
    group.members.includes(messages[end])
  );
  const first = groups[Math.max(0, groupIndex - 1)].members[0];
  const members = groups[groupIndex].members;
  const last = members[members.length - 1];
  return [messages.indexOf(first), messages.indexOf(last)];
}
