// Copyright 2025-2026 miaotouy(Github@miaotouy)
import { describe, expect, it } from "vitest";
import type { ChatMessageNode } from "../../../../../../shared/chat/types/message";
import { getRoleDisplay } from "./graphContentUtils";

describe("tree graph avatars", () => {
  const profileStore = { getEffectiveProfile: () => null };
  const agentStore = { getAgentById: () => null };

  it.each(["snapshot", "current"])(
    "resolves an agent asset from the %s identity",
    (source) => {
      const agent = {
        id: "agent-a",
        icon: "assets/portrait.png",
        name: "助手",
      };
      const node = {
        role: "assistant",
        metadata: {
          agentId: agent.id,
          ...(source === "snapshot" ? { agentIcon: agent.icon } : {}),
        },
      } as ChatMessageNode;

      expect(
        getRoleDisplay(node, profileStore, {
          getAgentById: () => ({
            ...agent,
            icon: source === "snapshot" ? "🤖" : agent.icon,
          }),
        }).icon
      ).toBe("appdata://agent-manager/agents/agent-a/assets/portrait.png");
    }
  );

  it.each([
    [
      "assistant",
      "avatar.png",
      "appdata://agent-manager/agents/actor/avatar.png",
    ],
    [
      "assistant",
      "appdata://llm-chat/agents/actor/avatar.png",
      "appdata://agent-manager/agents/actor/avatar.png",
    ],
    [
      "user",
      "avatar.png",
      "appdata://user-profile-manager/user-profiles/actor/avatar.png",
    ],
    [
      "user",
      "appdata://llm-chat/user-profiles/actor/avatar.png",
      "appdata://user-profile-manager/user-profiles/actor/avatar.png",
    ],
    [
      "assistant",
      "https://example.com/avatar.png",
      "https://example.com/avatar.png",
    ],
    ["assistant", "🦉", "🦉"],
  ])("resolves %s avatar %s", (role, icon, expected) => {
    const node = {
      role,
      metadata:
        role === "assistant"
          ? { agentId: "actor", agentIcon: icon }
          : { userProfileId: "actor", userProfileIcon: icon },
    } as ChatMessageNode;
    expect(getRoleDisplay(node, profileStore, agentStore).icon).toBe(expected);
  });
});
