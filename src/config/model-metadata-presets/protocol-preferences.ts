import type { LegacyModelMetadataRule } from "@aiohub/model-metadata-core";
import type { ModelMetadataProperties } from "../../types/model-metadata";

/** Preferences describe model suitability; channel support is checked separately. */
export const protocolPreferenceRules: LegacyModelMetadataRule<ModelMetadataProperties>[] =
  [
    {
      id: "protocol-preference-claude-chat",
      matchType: "model",
      matchValue: "(?:^|/)claude(?:-|$)",
      useRegex: true,
      properties: {
        protocolPreferences: {
          chat: ["anthropic-messages", "openai-chat-completions"],
        },
      },
      priority: 15,
      enabled: true,
      description: "Claude 对话优先使用 Messages",
    },
    {
      id: "protocol-preference-gemini-chat",
      matchType: "model",
      matchValue: "(?:^|/)gemini(?:-|$)",
      useRegex: true,
      properties: {
        protocolPreferences: {
          chat: ["gemini-generate-content", "openai-chat-completions"],
        },
      },
      priority: 15,
      enabled: true,
      description: "Gemini 对话优先使用 GenerateContent",
    },
    {
      id: "protocol-preference-openai-responses-chat",
      matchType: "model",
      matchValue:
        "(?:^|/)(?:gpt-(?:[5-9]|[1-9][0-9]+)(?:[.:-]|$)|o[134](?:[-:]|$))",
      useRegex: true,
      properties: {
        protocolPreferences: {
          chat: ["openai-responses", "openai-chat-completions"],
        },
      },
      priority: 15,
      enabled: true,
      description: "GPT-5 及以后和 o 系列推理模型对话优先使用 Responses",
    },
  ];
