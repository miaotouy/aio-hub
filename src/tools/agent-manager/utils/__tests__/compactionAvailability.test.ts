// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { compactionAvailability } from "../compactionAvailability";
import { resolveChatToolPlan } from "@/backend/chat/execution/tool-plan";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import type { ChatAgent } from "@/shared/agents/types";
import type { LlmProfile } from "@/types/llm-profiles";

it.each([
  { type: "openai", mode: "text", enabled: true, tools: true, native: false },
  { type: "openai", mode: "auto", enabled: true, tools: true, native: false },
  { type: "new-api", mode: "native", enabled: true, tools: true, native: true },
  {
    type: "new-api",
    mode: "native",
    enabled: true,
    tools: true,
    native: false,
  },
  { type: "vcp", mode: "auto", enabled: true, tools: true, native: true },
  { type: "vcp", mode: "text", enabled: true, tools: true, native: true },
  { type: "vcp", mode: "auto", enabled: true, tools: false, native: true },
  { type: "openai", mode: "auto", enabled: false, tools: true, native: true },
] as const)(
  "matches execution availability for $type/$mode with compression=$enabled",
  (entry) => {
    const profile = {
      id: "profile",
      type: entry.type,
      baseUrl: "https://proxy.example/v1",
      models: [{ id: "model", capabilities: { toolUse: entry.native } }],
    } as LlmProfile;
    const agent = {
      profileId: profile.id,
      modelId: "model",
      parameters: {
        contextCompression: { enabled: entry.enabled, autoTrigger: false },
      },
      toolCallConfig: {
        ...DEFAULT_TOOL_CALL_CONFIG,
        enabled: true,
        formatMode: entry.mode,
      },
    } as ChatAgent;
    const definitions = entry.tools
      ? [
          {
            toolId: "fixture",
            toolName: "fixture",
            methods: [{ name: "read", parameters: [], returnType: "string" }],
          },
        ]
      : [];
    const plan = resolveChatToolPlan({
      profile,
      profiles: [profile],
      modelId: "model",
      config: agent.toolCallConfig,
      compression: agent.parameters?.contextCompression,
      registration: { status: "disconnected", exposedTools: [] },
      discover: () => definitions,
    });
    expect(
      compactionAvailability(agent, [profile], undefined, entry.tools).available
    ).toBe(plan.compaction === true);
  }
);
