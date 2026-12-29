// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { backendChatGenerationClient as generations } from "../backend-chat-generation-client";
import { backendUserProfilesClient as profiles } from "../backend-user-profiles-client";
import { backendSessionsClient as sessions } from "../backend-sessions-client";
import { createDefaultUserProfileConfig } from "@/shared/user-profiles/types";
import { relayCommand, relayId } from "@/shared/runtime/relay";
import { isEntityId } from "@/shared/runtime/entity-id";
import { currentWakeTarget } from "./message-shot";
import type { ControlCommand } from "./protocol";

function fail(code: string): never {
  throw Object.assign(Error(code), { code });
}
export async function wakeControl(
  c: ControlCommand,
  signal: AbortSignal,
  expiresAt: number
) {
  const check = () => {
    if (signal.aborted || Date.now() >= expiresAt) fail("COMMAND_TIMEOUT");
  };
  check();
  if (c.op === "wake-target") return currentWakeTarget();
  if (c.op === "wake-profile") {
    const id = c.ref;
    if (
      !relayId(id) ||
      typeof c.text !== "string" ||
      !c.text.trim() ||
      c.text.length > 48 ||
      /[\r\n]/.test(c.text)
    )
      fail("INVALID_RELAY");
    const name = c.text.trim();
    const existing = await profiles.get(id);
    if (existing) {
      if (existing.enabled === false || existing.name !== name)
        fail("RELAY_PROFILE_UNAVAILABLE");
      return { profileId: id, created: false };
    }
    check();
    await profiles.save({
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      profile: {
        ...createDefaultUserProfileConfig(),
        id,
        name,
        displayName: name,
        icon: "📨",
        enabled: true,
        createdAt: new Date().toISOString(),
        content:
          "本机另一实例的接力发送方。本轮为自动投递，仅延续已授权的任务；没有新增人工授权。",
      },
    });
    return { profileId: id, created: true };
  }
  if (c.op === "wake-status") {
    if (!isEntityId(c.ref)) fail("INVALID_RELAY");
    const { snapshot: run } = await generations.read(c.ref);
    if (!run.operationId.startsWith("wake-")) fail("INVALID_RELAY");
    const session = await sessions.get(run.sessionId);
    const user = run.userNodeId && session?.detail.nodes[run.userNodeId];
    return {
      id: run.id,
      sessionId: run.sessionId,
      status: run.status,
      modelId: run.binding.modelId,
      anchor: user ? user.parentId : undefined,
      profileId: user ? user.metadata?.userProfileId : undefined,
      userNodeId: run.userNodeId,
      assistantNodeId: run.assistantNodeId,
    };
  }
  return generations.submit(relayCommand(c));
}
