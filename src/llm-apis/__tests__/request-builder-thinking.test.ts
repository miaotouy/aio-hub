// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { describe, expect, it } from "vitest";
import { resolveModelExecution } from "@aiohub/llm-core";
import type { LlmRequestOptions } from "@/llm-apis/common";
import { filterParametersByCapabilities } from "@/llm-apis/request-builder";
import type { LlmModelInfo, LlmProfile } from "@/types/llm-profiles";

function createProfile(type: LlmProfile["type"]): LlmProfile {
  return {
    id: `test-${type}`,
    name: `Test ${type}`,
    type,
    baseUrl: "https://example.com/v1",
    apiKeys: ["test-key"],
    enabled: true,
    models: [],
  };
}

function createThinkingModel(
  id: string,
  thinkingConfigType: "budget" | "effort",
  provider?: string
): LlmModelInfo {
  return {
    id,
    name: id,
    provider,
    capabilities: {
      thinking: true,
      thinkingConfigType,
    },
  };
}

function createOptions(
  modelId: string,
  overrides: Partial<LlmRequestOptions>
): LlmRequestOptions {
  return {
    profileId: "test-profile",
    modelId,
    messages: [{ role: "user", content: "Think" }],
    ...overrides,
  };
}

describe("filterParametersByCapabilities thinking parameters", () => {
  it.each(["openai-compatible", "deepseek", "vcp"] as const)(
    "preserves the streaming usage opt-out for %s without a chunk callback",
    (provider) => {
      const result = filterParametersByCapabilities(
        createOptions("model", {
          stream: true,
          streamOptions: { includeUsage: false },
        }),
        createProfile(provider)
      );
      expect(result.streamOptions).toEqual({ includeUsage: false });
    }
  );
  it.each(["claude", "vertexai"] as const)(
    "preserves Opus 5.5 effort through %s",
    (provider) => {
      const modelId = "claude-opus-5-5";
      const result = filterParametersByCapabilities(
        createOptions(modelId, { reasoningEffort: "xhigh" }),
        createProfile(provider),
        createThinkingModel(modelId, "effort", "anthropic")
      );
      expect(result.reasoningEffort).toBe("xhigh");
    }
  );

  it("preserves Gemini 3 effort and summaries behind OpenAI-compatible profiles", () => {
    const modelId = "gemini-3.1-pro-preview";
    const result = filterParametersByCapabilities(
      createOptions(modelId, {
        reasoningEffort: "high",
        includeThoughts: true,
      }),
      createProfile("openai-compatible"),
      createThinkingModel(modelId, "effort", "google")
    );

    expect(result.reasoningEffort).toBe("high");
    expect(result.includeThoughts).toBe(true);
  });

  it.each([
    ["gateway-alias", "gemini", true],
    ["gemini-named-proxy", "openai", undefined],
  ] as const)(
    "uses the saved model family to filter summaries for %s",
    (modelId, apiFamily, includeThoughts) => {
      const result = filterParametersByCapabilities(
        createOptions(modelId, { includeThoughts: true }),
        createProfile("openai-compatible"),
        { ...createThinkingModel(modelId, "effort"), apiFamily }
      );

      expect(result.includeThoughts).toBe(includeThoughts);
    }
  );

  it("preserves Gemini 2.5 budgets and summaries behind OpenAI profiles", () => {
    const modelId = "gemini-2.5-pro";
    const result = filterParametersByCapabilities(
      createOptions(modelId, {
        thinkingEnabled: true,
        thinkingBudget: 4096,
        includeThoughts: true,
      }),
      createProfile("openai"),
      createThinkingModel(modelId, "budget", "google")
    );

    expect(result.thinkingEnabled).toBe(true);
    expect(result.thinkingBudget).toBe(4096);
    expect(result.includeThoughts).toBe(true);
  });

  it("uses model thinking capability to control reasoning parameters", () => {
    const modelId = "deepseek-v4-pro";
    const profile = createProfile("deepseek");

    const enabled = filterParametersByCapabilities(
      createOptions(modelId, { reasoningEffort: "high" }),
      profile,
      createThinkingModel(modelId, "effort", "deepseek")
    );
    const disabled = filterParametersByCapabilities(
      createOptions(modelId, { reasoningEffort: "high" }),
      profile,
      {
        id: modelId,
        name: modelId,
        provider: "deepseek",
        capabilities: { thinking: false, thinkingConfigType: "none" },
      }
    );

    const unspecified = filterParametersByCapabilities(
      createOptions(modelId, {
        reasoningEffort: "high",
        thinkingEnabled: false,
      }),
      profile
    );

    expect(enabled.reasoningEffort).toBe("high");
    expect(disabled.reasoningEffort).toBeUndefined();
    expect(unspecified.reasoningEffort).toBeUndefined();
    expect(unspecified.thinkingEnabled).toBeUndefined();
  });

  it("does not preserve Gemini summaries for non-Gemini thinking models", () => {
    const modelId = "gpt-5";
    const result = filterParametersByCapabilities(
      createOptions(modelId, {
        reasoningEffort: "low",
        includeThoughts: true,
      }),
      createProfile("openai"),
      createThinkingModel(modelId, "effort", "openai")
    );

    expect(result.reasoningEffort).toBe("low");
    expect(result.includeThoughts).toBeUndefined();
  });
});

describe("filterParametersByCapabilities Ollama tool parameters", () => {
  const tools: NonNullable<LlmRequestOptions["tools"]> = [
    {
      type: "function",
      function: {
        name: "lookup",
        parameters: { type: "object", properties: {} },
      },
    },
  ];

  it("keeps tools and tool choice for a tool-capable Ollama model", () => {
    const result = filterParametersByCapabilities(
      createOptions("qwen3", { tools, toolChoice: "required" }),
      createProfile("ollama"),
      {
        id: "qwen3",
        name: "qwen3",
        capabilities: { toolUse: true },
      }
    );

    expect(result.tools).toEqual(tools);
    expect(result.toolChoice).toBe("required");
  });

  it("removes tools when the selected Ollama model explicitly lacks tool use", () => {
    const result = filterParametersByCapabilities(
      createOptions("plain-model", { tools, toolChoice: "required" }),
      createProfile("ollama"),
      {
        id: "plain-model",
        name: "plain-model",
        capabilities: { toolUse: false },
      }
    );

    expect(result.tools).toBeUndefined();
    expect(result.toolChoice).toBeUndefined();
  });
});

describe("aggregate protocol parameter capabilities", () => {
  it("preserves SiliconFlow topK on Chat Completions and uses Claude capabilities after a switch", () => {
    const profile = createProfile("siliconflow");
    const model = { id: "custom-model" };
    const options = createOptions(model.id, { topK: 40, presencePenalty: 0.5 });
    const defaults = resolveModelExecution({
      profile,
      model,
      operation: "chat",
    });
    expect(
      filterParametersByCapabilities(options, defaults.effectiveProfile).topK
    ).toBe(40);
    const switched = resolveModelExecution({
      profile: {
        ...profile,
        options: { routingDefaults: { chat: "anthropic-messages" } },
      },
      model,
      operation: "chat",
    });
    expect(switched.effectiveProfile.type).toBe("claude");
    expect(
      filterParametersByCapabilities(options, switched.effectiveProfile)
        .presencePenalty
    ).toBeUndefined();
  });
});

describe("model output and sampling constraints", () => {
  it("bounds both output aliases and honors discovered sampling capabilities", () => {
    const model: LlmModelInfo = {
      id: "custom-model",
      name: "Custom",
      tokenLimits: { output: 128000 },
      supportedFeatures: { parameters: ["top_p"] },
    };
    const result = filterParametersByCapabilities(
      createOptions(model.id, {
        maxTokens: 262144,
        maxCompletionTokens: 262144,
        temperature: 0.2,
        topP: 0.8,
      }),
      createProfile("openai"),
      model
    );
    expect(result).toMatchObject({
      maxTokens: 128000,
      maxCompletionTokens: 128000,
      topP: 0.8,
    });
    expect(result.temperature).toBeUndefined();
  });
});

it("bounds the required Anthropic default budget for a legacy model", () => {
  const result = filterParametersByCapabilities(
    createOptions("claude-legacy", {}),
    createProfile("claude"),
    {
      id: "claude-legacy",
      name: "Legacy Claude",
      tokenLimits: { output: 8192 },
    }
  );
  expect(result.maxTokens).toBe(8192);
});
