// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendSessionsClient } from "@/services/backend-sessions-client";
import type { SessionMentions } from "@/shared/chat/session-mentions";
import { sessionViews } from "../storage/sessionViews";

/** Resolve in the chat workspace that owns the composer. */
export async function resolveSessionMentions(
  mentions: SessionMentions
): Promise<SessionMentions> {
  const sources = new Map<
    string,
    ReturnType<typeof backendSessionsClient.get>
  >();
  const bindings = await Promise.all(
    Object.entries(mentions).map(async ([key, binding]) => {
      let source = sources.get(binding.sessionId);
      if (!source) {
        source = backendSessionsClient
          .get(binding.sessionId)
          .then((snapshot) => {
            if (snapshot) sessionViews.restore(snapshot.detail);
            return snapshot;
          });
        sources.set(binding.sessionId, source);
      }
      const snapshot = await source;
      const pinnedLeafId =
        binding.pinnedLeafId ?? binding.leafId ?? snapshot?.detail.activeLeafId;
      if (
        !pinnedLeafId ||
        !snapshot ||
        !Object.hasOwn(snapshot.detail.nodes, pinnedLeafId)
      ) {
        throw Object.assign(
          new Error(`会话引用「${binding.label}」已失效，请重选分支或移除引用`),
          { code: "SESSION_MENTION_UNAVAILABLE" }
        );
      }
      return [
        key,
        { sessionId: binding.sessionId, label: binding.label, pinnedLeafId },
      ] as const;
    })
  );
  return Object.fromEntries(bindings);
}
