// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import preset from "../../../public/agent-presets/builtin-subagent/config.json";
import {
  AgentCategory,
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_AGENT_EXTENSION_CONFIG,
  type ChatAgent,
} from "../../shared/agents/types";
import type { AgentRepository } from "../agents/repository";
/** Materialize the bundled baseline once; saved edits and disabled state remain authoritative. */
export class SubAgentBaseline {
  private pending?: Promise<void>;
  constructor(private agents: AgentRepository) {}
  ensure() {
    return (this.pending ??= (async () => {
      const id = "builtin-subagent";
      if (await this.agents.get(id)) return;
      const agent: ChatAgent = {
        id,
        agentSchemaVersion: preset.agentSchemaVersion,
        agentVersion: preset.agentVersion,
        presetOrigin: { id, baseVersion: preset.agentVersion },
        name: preset.name,
        displayName: preset.displayName,
        description: preset.description,
        icon: preset.icon,
        category: AgentCategory.Workflow,
        tags: [...preset.tags],
        profileId: "",
        modelId: "",
        createdAt: new Date().toISOString(),
        parameters: structuredClone(preset.parameters),
        greetings: [],
        extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
        toolCallConfig: {
          ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
          ...preset.toolCallConfig,
          mode: "auto",
          formatMode: "auto",
        },
        subAgentConfig: {
          ...preset.subAgentConfig,
          modelBindingMode: "inherit_caller",
        },
        presetMessages: structuredClone(
          preset.presetMessages
        ) as ChatAgent["presetMessages"],
      };
      await this.agents.materializeMissing(agent);
    })().finally(() => {
      this.pending = undefined;
    }));
  }
}
