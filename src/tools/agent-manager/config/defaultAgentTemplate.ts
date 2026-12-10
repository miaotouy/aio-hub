// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import guide from "@/config/agent-presets/agent-config-wizard";
import type { AgentPreset } from "@/shared/agents/types";

/** First-use chat setup uses the same guide as the preset picker. */
export function createDefaultAgentTemplate(): Omit<AgentPreset, "id"> {
  return JSON.parse(JSON.stringify(guide));
}
