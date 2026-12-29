// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { ChatGenerationCommand } from "./chat-generation";
import { isEntityId } from "./entity-id";
export function relayId(id: unknown): id is string {
  return isEntityId(id) && /^relay-[a-zA-Z0-9_-]{1,64}$/.test(id);
}

export function relayCommand(c: {
  op: string;
  args?: Record<string, unknown>;
  text?: string;
}): ChatGenerationCommand {
  const { sessionId, anchor, agentId, revision, profileId, eventId } =
    c.args ?? {};
  if (
    c.op !== "wake" ||
    !isEntityId(sessionId) ||
    !isEntityId(anchor) ||
    !isEntityId(agentId) ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !relayId(profileId) ||
    !isEntityId(eventId) ||
    eventId.length > 100 ||
    typeof c.text !== "string" ||
    !c.text.trim() ||
    c.text.length > 16384
  )
    throw Object.assign(Error("无效的接力请求"), { code: "INVALID_RELAY" });
  // Replay the identical command. The generation journal resolves retries before checking the live revision.
  return {
    operationId: "wake-" + eventId,
    sessionId,
    targetNodeId: anchor,
    expectedSessionRevision: revision,
    agent: { id: agentId },
    relayProfileId: profileId,
    mode: "send",
    queueMode: "chained",
    input: {
      text: "【本机自动接力 · " + profileId + "】\n" + c.text,
      enableMacroParsing: false,
    },
  };
}
