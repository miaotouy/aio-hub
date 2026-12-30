// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { ChatSessionIndex } from "@/shared/chat/session";
import {
  activeSessionMentions,
  mentionLabel,
  mentionMarker,
  newMentionKey,
  type SessionMentions,
} from "@/shared/chat/session-mentions";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { formatDateTime, formatRelativeTime } from "@/utils/time";
import {
  compareSessionRecency,
  sessionListTime,
  sessionNavigationTitle,
} from "../../composables/sidebar/sessionNavigation";
import { useChatClock } from "../../composables/ui/useChatClock";
import { useLlmChatStore } from "../../stores/llmChatStore";

export interface MentionEditorProps {
  sessionMentions?: SessionMentions;
  sessionMentionScope?: string | null;
  sessionMentionAvailability?: string;
  invalidSessionMentions?: ReadonlySet<string>;
}

export interface MentionAnchor {
  key: string;
  anchor: HTMLElement;
  interactive: boolean;
}

export function sameMentionBindings(a: SessionMentions, b: SessionMentions) {
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(
      (key) =>
        a[key].sessionId === b[key]?.sessionId &&
        a[key].label === b[key]?.label &&
        a[key].pinnedLeafId === b[key]?.pinnedLeafId &&
        a[key].leafId === b[key]?.leafId
    )
  );
}

export function sessionMentionQuery(text: string, cursor: number) {
  const match = /(^|[^\w.@＋+\-【])[@＠]([^\n\r@＠/【】]*)$/u.exec(
    text.slice(0, cursor)
  );
  if (!match || match[2].length > 120) return null;
  return { from: match.index + match[1].length, to: cursor, query: match[2] };
}

export function useSessionMentionEditor() {
  const store = useLlmChatStore();
  const now = useChatClock();

  function candidates(text: string, bindings: SessionMentions, query = "") {
    const agents = useAgentStore();
    const selected = new Set(
      Object.values(activeSessionMentions(text, bindings)).map(
        (binding) => binding.sessionId
      )
    );
    const name = query.trim().toLocaleLowerCase();
    const matches = store.sessions
      .filter(
        (session) =>
          session.id !== store.currentSessionId &&
          !selected.has(session.id) &&
          sessionNavigationTitle(session).toLocaleLowerCase().includes(name)
      )
      .sort(compareSessionRecency)
      .slice(0, 30);
    const titleCount = new Map<string, number>();
    for (const session of matches) {
      const title = sessionNavigationTitle(session);
      titleCount.set(title, (titleCount.get(title) ?? 0) + 1);
    }
    return matches.map((session) => {
      const agentId = session.subAgent?.agentId ?? session.displayAgentId;
      const agent = agentId ? agents.getAgentById(agentId) : undefined;
      const title = sessionNavigationTitle(session);
      const time = sessionListTime(session);
      return {
        id: session.id,
        title,
        detail: [
          agent?.displayName ?? agent?.name,
          (titleCount.get(title) ?? 0) > 1 && Number.isFinite(Date.parse(time))
            ? formatDateTime(time, "yyyy-MM-dd HH:mm:ss")
            : formatRelativeTime(time, now.value),
        ]
          .filter(Boolean)
          .join(" · "),
      };
    });
  }

  function insert(text: string, bindings: SessionMentions, sessionId: string) {
    if (sessionId === store.currentSessionId) return;
    const session: ChatSessionIndex | null =
      store.getSessionIndexById(sessionId);
    if (!session) return;
    const active = activeSessionMentions(text, bindings);
    if (
      Object.values(active).some((mention) => mention.sessionId === sessionId)
    )
      return;

    const used: SessionMentions = {};
    const conflicts = new Set<string>();
    for (const node of Object.values(store.currentSessionDetail?.nodes ?? {})) {
      for (const [key, binding] of Object.entries(
        node.metadata?.sessionMentions ?? {}
      )) {
        if (used[key] && used[key].sessionId !== binding.sessionId)
          conflicts.add(key);
        used[key] = binding;
      }
    }
    Object.assign(used, active);
    const key =
      Object.keys(used).find(
        (candidate) =>
          !conflicts.has(candidate) && used[candidate].sessionId === sessionId
      ) ?? newMentionKey(used);
    const label = mentionLabel(sessionNavigationTitle(session));
    return {
      marker: mentionMarker(key, label),
      bindings: { ...active, [key]: { sessionId, label } },
    };
  }

  return { candidates, insert };
}
