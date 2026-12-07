// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  applyThinkingOverride,
  buildEffectiveParameters,
  resolveEffectiveThinking,
  buildThinkingBudgetPatch,
  isThinkingOverride,
} from "@/shared/chat/parameter-config";
import type { LlmModelInfo, LlmProfile } from "@/types/llm-profiles";
import {
  buildAnthropicMessagesBody,
  buildOpenAiCompatibleBody,
  buildGoogleGenerateContentBody,
  resolveModelExecution,
} from "@aiohub/llm-core";
import { generationCommand } from "@/backend/chat/generation-command";
import { validateContextPreview } from "@/backend/chat/context-command";
import { filterParametersByCapabilities } from "@/llm-apis/request-builder";
import { toAnthropicCoreRequest } from "@/llm-apis/adapters/anthropic/chat-executor";
import { toGeminiCoreRequest } from "@/llm-apis/adapters/gemini/chat-executor";
import type { LlmRequestOptions } from "@/llm-apis/types";
const effort: LlmModelInfo = {
  id: "custom-alias",
  name: "Alias",
  capabilities: {
    thinking: true,
    thinkingConfigType: "effort",
    reasoningEffortOptions: ["low", "medium", "high"],
  },
};
const budget: LlmModelInfo = {
  ...effort,
  capabilities: { thinking: true, thinkingConfigType: "budget" },
  tokenLimits: { output: 32768 },
};
const wire = (input: Parameters<typeof applyThinkingOverride>[0]) =>
  buildEffectiveParameters(applyThinkingOverride(input));
describe("effective thinking shared by the composer and generation", () => {
  it("inherits the session's enabled value and preserves saved values when the target rejects it", () => {
    const agentParameters = {
      reasoningEffort: "low",
      enabledParameters: ["reasoningEffort"] as const,
    };
    const input = {
      agentParameters: {
        ...agentParameters,
        enabledParameters: [...agentParameters.enabledParameters],
      },
      sessionOverrides: { reasoningEffort: "high" },
      model: effort,
    };
    expect(resolveEffectiveThinking(input)).toMatchObject({
      source: "session",
      effective: { reasoningEffort: "high" },
    });
    expect(wire(input).reasoningEffort).toBe("high");
    input.sessionOverrides.reasoningEffort = "xhigh";
    expect(wire(input)).not.toHaveProperty("reasoningEffort");
    expect(resolveEffectiveThinking(input).source).toBe("provider-default");
    expect(input.sessionOverrides.reasoningEffort).toBe("xhigh");
    expect(
      wire({
        ...input,
        model: { ...effort, defaultThinking: { reasoningEffort: "medium" } },
      }).reasoningEffort
    ).toBe("medium");
  });
  it("distinguishes a missing request override from an explicit return to model or provider defaults", () => {
    const input = {
      model: effort,
      agentParameters: { reasoningEffort: "high" },
    };
    expect(wire(input).reasoningEffort).toBe("high");
    expect(
      wire({ ...input, thinkingOverride: { reasoningEffort: "" } })
    ).not.toHaveProperty("reasoningEffort");
    expect(
      wire({
        ...input,
        model: { ...effort, defaultThinking: { reasoningEffort: "low" } },
        thinkingOverride: { reasoningEffort: "" },
      }).reasoningEffort
    ).toBe("low");
    expect(
      wire({ ...input, sessionOverrides: { enabledParameters: [] } })
    ).not.toHaveProperty("reasoningEffort");
  });
  it.each(["switch", "budget", "none"] as const)(
    "cleans inherited fields for target %s",
    (type) => {
      const result = wire({
        model: {
          ...budget,
          capabilities: { thinking: type !== "none", thinkingConfigType: type },
        },
        agentParameters: {
          reasoningEffort: "high",
          thinkingEnabled: false,
          thinkingBudget: 8192,
        },
      });
      expect(result.reasoningEffort).toBeUndefined();
      expect(result.thinkingBudget).toBeUndefined();
      expect(result.thinkingEnabled).toBe(type === "none" ? undefined : false);
    }
  );
  it("keeps switch off distinct from returning to default", () => {
    const input = {
      model: {
        ...effort,
        capabilities: { thinking: true, thinkingConfigType: "switch" as const },
      },
      agentParameters: { thinkingEnabled: true },
    };
    expect(
      wire({ ...input, thinkingOverride: { thinkingEnabled: false } })
        .thinkingEnabled
    ).toBe(false);
    expect(
      wire({ ...input, thinkingOverride: { thinkingEnabled: null } })
    ).not.toHaveProperty("thinkingEnabled");
  });
  it("tracks session budget ownership and accepts a request budget while inheriting the enabled switch", () => {
    const input = {
      model: budget,
      agentParameters: { thinkingEnabled: true, thinkingBudget: 4096 },
      sessionOverrides: { thinkingBudget: 8192 },
    };
    expect(resolveEffectiveThinking(input)).toMatchObject({
      source: "session",
      effective: { thinkingEnabled: true, thinkingBudget: 8192 },
    });
    expect(
      resolveEffectiveThinking({
        ...input,
        thinkingOverride: { thinkingBudget: 16384 },
      })
    ).toMatchObject({
      source: "override",
      effective: { thinkingEnabled: true, thinkingBudget: 16384 },
    });
  });
  it.each([true, false])(
    "protects the effective output field for a model default budget (completion=%s)",
    (completion) => {
      const input = {
        model: {
          ...budget,
          defaultThinking: { thinkingEnabled: true, thinkingBudget: 16384 },
        },
        agentParameters: {
          maxTokens: 2048,
          maxCompletionTokens: 4096,
          enabledParameters: completion
            ? (["maxTokens", "maxCompletionTokens"] as (
                "maxTokens" | "maxCompletionTokens"
              )[])
            : (["maxTokens"] as "maxTokens"[]),
        },
      };
      const result = wire(input);
      expect(result.thinkingBudget).toBe(16384);
      expect(result[completion ? "maxCompletionTokens" : "maxTokens"]).toBe(
        20480
      );
      expect(input.agentParameters.maxCompletionTokens).toBe(4096);
    }
  );
  it("fits a requested budget below the model's output cap", () => {
    expect(
      buildThinkingBudgetPatch({
        parameters: {},
        thinkingBudget: 100000,
        maxTokensLimit: 16384,
      })
    ).toEqual({ maxTokens: 16384, thinkingBudget: 15360 });
  });
  it.each(["claude", "gemini", "openai"] as const)(
    "protects virtual-channel budgets before dispatch to %s",
    (type) => {
      const model = { ...budget, id: "gemini-2.5-flash" };
      const profile: LlmProfile = {
        id: "virtual",
        name: "Virtual",
        type: "virtual",
        baseUrl: "",
        enabled: true,
        apiKeys: [],
        models: [model],
      };
      const agentParameters = {
        maxTokens: 2048,
        maxCompletionTokens: 4096,
        enabledParameters: ["maxTokens", "maxCompletionTokens"] as (
          "maxTokens" | "maxCompletionTokens"
        )[],
      };
      const parameters = wire({
        model,
        profile,
        agentParameters,
        thinkingOverride: { thinkingEnabled: true, thinkingBudget: 16384 },
      });
      const physicalProfile = { ...profile, type };
      const filtered = filterParametersByCapabilities(
        {
          profileId: physicalProfile.id,
          modelId: model.id,
          messages: [],
          ...parameters,
        },
        physicalProfile,
        model
      ) as LlmRequestOptions;
      const output =
        type === "claude"
          ? buildAnthropicMessagesBody(toAnthropicCoreRequest(filtered))
              .max_tokens
          : type === "gemini"
            ? (
                buildGoogleGenerateContentBody(
                  { provider: type, baseUrl: "https://example.com" },
                  toGeminiCoreRequest(filtered)
                ).generationConfig as Record<string, unknown>
              ).maxOutputTokens
            : buildOpenAiCompatibleBody(toAnthropicCoreRequest(filtered))
                .max_completion_tokens;
      expect(output).toBe(20480);
      expect(parameters.thinkingBudget).toBe(16384);
      expect(agentParameters.maxTokens).toBe(2048);
      expect(agentParameters.maxCompletionTokens).toBe(4096);
    }
  );
  it.each([false, null] as const)(
    "serializes Gemini thinking override %s through the shared resolver",
    (thinkingEnabled) => {
      const model = { ...budget, id: "gemini-2.5-flash" };
      const profile: LlmProfile = {
        id: "gemini",
        name: "Gemini",
        type: "gemini",
        baseUrl: "https://example.com",
        enabled: true,
        apiKeys: [],
        models: [model],
      };
      const parameters = wire({
        model,
        profile,
        agentParameters: { thinkingEnabled: true, thinkingBudget: 8192 },
        thinkingOverride: { thinkingEnabled },
      });
      const filtered = filterParametersByCapabilities(
        {
          profileId: profile.id,
          modelId: model.id,
          messages: [],
          ...parameters,
        },
        profile,
        model
      );
      const body = buildGoogleGenerateContentBody(
        { provider: "gemini", baseUrl: profile.baseUrl },
        toGeminiCoreRequest(filtered as LlmRequestOptions)
      );
      expect(
        (body.generationConfig as Record<string, unknown>).thinkingConfig
      ).toEqual(thinkingEnabled === false ? { thinkingBudget: 0 } : undefined);
    }
  );
  it.each([
    "claude",
    "gemini",
    "openai",
    "openai-compatible",
    "new-api",
  ] as const)(
    "protects the output field sent by %s after inheriting both output limits",
    (type) => {
      const model: LlmModelInfo = {
        ...budget,
        ...(type === "new-api" && {
          routing: { bindings: { chat: { adapterId: "anthropic-messages" } } },
        }),
      };
      const profile: LlmProfile = {
        id: "profile",
        name: "Profile",
        type,
        baseUrl: "https://example.com",
        enabled: true,
        apiKeys: [],
        models: [model],
      };
      const input = {
        model,
        profile,
        agentParameters: {
          maxTokens: 2048,
          maxCompletionTokens: 4096,
          enabledParameters: ["maxTokens", "maxCompletionTokens"] as (
            "maxTokens" | "maxCompletionTokens"
          )[],
        },
        thinkingOverride: { thinkingEnabled: true, thinkingBudget: 16384 },
      };
      const { effectiveProfile } = resolveModelExecution({
        profile,
        model,
        operation: "chat",
      });
      const filtered = filterParametersByCapabilities(
        {
          profileId: profile.id,
          modelId: model.id,
          messages: [],
          ...wire(input),
        },
        effectiveProfile,
        model
      );
      const request =
        effectiveProfile.type === "gemini"
          ? toGeminiCoreRequest(filtered as LlmRequestOptions)
          : toAnthropicCoreRequest(filtered as LlmRequestOptions);
      const output =
        effectiveProfile.type === "claude"
          ? buildAnthropicMessagesBody(request).max_tokens
          : effectiveProfile.type === "gemini"
            ? (
                buildGoogleGenerateContentBody(
                  { provider: "gemini", baseUrl: profile.baseUrl },
                  request
                ).generationConfig as Record<string, unknown>
              ).maxOutputTokens
            : buildOpenAiCompatibleBody(request)[
                type === "openai" ? "max_completion_tokens" : "max_tokens"
              ];
      expect(output).toBe(20480);
      expect(resolveEffectiveThinking(input).effective.thinkingBudget).toBe(
        16384
      );
      expect(input.agentParameters.maxTokens).toBe(2048);
    }
  );
  it.each([
    {
      modelCustom: { output_config: { effort: "high" } },
      requestCustom: undefined,
      override: "low",
      expected: "high",
      source: "custom",
    },
    {
      modelCustom: { output_config: { effort: "high" } },
      requestCustom: { output_config: { effort: "medium" } },
      override: "low",
      expected: "medium",
      source: "custom",
    },
    {
      modelCustom: { reasoningEffort: "high" },
      requestCustom: undefined,
      override: "low",
      expected: "low",
      source: "override",
    },
    {
      modelCustom: { reasoningEffort: "high" },
      requestCustom: undefined,
      override: "",
      expected: "high",
      source: "custom",
    },
  ])(
    "matches model custom thinking with the final Anthropic request: %j",
    ({ modelCustom, requestCustom, override, expected, source }) => {
      const model: LlmModelInfo = { ...effort, customParameters: modelCustom };
      const profile: LlmProfile = {
        id: "profile",
        name: "Profile",
        type: "claude",
        baseUrl: "https://example.com",
        enabled: true,
        apiKeys: [],
        models: [model],
      };
      const input = {
        model,
        profile,
        thinkingOverride: { reasoningEffort: override },
        agentParameters: requestCustom
          ? { custom: { enabled: true, params: requestCustom } }
          : {},
      };
      const filtered = filterParametersByCapabilities(
        {
          profileId: profile.id,
          modelId: model.id,
          messages: [],
          ...wire(input),
        },
        profile,
        model
      );
      const body = buildAnthropicMessagesBody(
        toAnthropicCoreRequest({
          ...model.customParameters,
          ...filtered,
        } as LlmRequestOptions)
      );
      expect(body.output_config).toEqual({ effort: expected });
      expect(resolveEffectiveThinking(input)).toMatchObject({
        source,
        effective: { reasoningEffort: expected },
      });
    }
  );
  it("uses custom output limits and keeps the protected budget consistent with the final unpacked request", () => {
    const input = {
      model: budget,
      agentParameters: {
        enabledParameters: [],
        custom: {
          enabled: true,
          params: {
            thinkingEnabled: true,
            thinkingBudget: 100000,
            maxCompletionTokens: 4096,
          },
        },
      },
    };
    expect(resolveEffectiveThinking(input).effective).toMatchObject({
      thinkingBudget: 31744,
      maxCompletionTokens: 32768,
    });
    expect(wire(input)).toMatchObject({
      thinkingEnabled: true,
      thinkingBudget: 31744,
      maxCompletionTokens: 32768,
    });
    expect(input.agentParameters.custom.params.thinkingBudget).toBe(100000);
  });
  it.each([
    [{ reasoningEffort: "low" }, { reasoningEffort: "low" }],
    [{ reasoning_effort: "low" }, { reasoningEffort: "low" }],
    [{ thinking: { type: "disabled" } }, { thinkingEnabled: false }],
    [{ output_config: { effort: "low" } }, { reasoningEffort: "low" }],
    [
      { generationConfig: { thinkingConfig: { thinkingLevel: "low" } } },
      { reasoningEffort: "low" },
    ],
  ])(
    "shows custom values ahead of the temporary setting: %j",
    (params, effective) => {
      const input = {
        model: effort,
        agentParameters: {
          reasoningEffort: "high",
          custom: { enabled: true, params },
        },
        thinkingOverride: { reasoningEffort: "medium" },
      };
      expect(resolveEffectiveThinking(input)).toMatchObject({
        source: "custom",
        effective,
      });
      expect(wire(input)).toMatchObject(params);
      expect(
        resolveEffectiveThinking({
          ...input,
          sessionOverrides: { custom: { enabled: false, params: {} } },
        }).source
      ).toBe("override");
    }
  );
  it("keeps adaptive thinking for an Anthropic alias when default effort is omitted", () => {
    const parameters = wire({
      model: effort,
      agentParameters: { reasoningEffort: "high" },
      thinkingOverride: { reasoningEffort: "" },
    });
    const body = buildAnthropicMessagesBody({
      model: effort.id,
      messages: [],
      thinkingConfigType: effort.capabilities!.thinkingConfigType,
      ...parameters,
    });
    expect(body.thinking).toEqual({ type: "adaptive" });
    expect(body.output_config).toBeUndefined();
    expect(
      buildOpenAiCompatibleBody({
        model: effort.id,
        messages: [],
        ...parameters,
      }).reasoning_effort
    ).toBeUndefined();
  });
  it("passes capability and custom wire overrides through the application adapter", () => {
    const profile = {
      id: "profile",
      name: "Profile",
      type: "claude" as const,
      baseUrl: "https://example.com",
      enabled: true,
      apiKeys: [],
      models: [effort],
    };
    const options = {
      profileId: profile.id,
      modelId: effort.id,
      messages: [],
      ...wire({ model: effort }),
    };
    const filtered = filterParametersByCapabilities(options, profile, effort);
    const body = buildAnthropicMessagesBody(
      toAnthropicCoreRequest({ ...options, ...filtered } as LlmRequestOptions)
    );
    expect(body.thinking).toEqual({ type: "adaptive" });
    expect(body.output_config).toBeUndefined();
    const customInput = { ...options, thinking: { type: "disabled" } };
    const custom = filterParametersByCapabilities(customInput, profile, effort);
    const disabled = buildAnthropicMessagesBody(
      toAnthropicCoreRequest({ ...options, ...custom } as LlmRequestOptions)
    );
    expect(disabled.thinking).toEqual({ type: "disabled" });
    expect(disabled).not.toHaveProperty("thinkingConfigType");
    expect(
      filterParametersByCapabilities(
        { ...options, reasoningEffort: "low" },
        { ...profile, type: "openai-compatible" },
        effort
      ).reasoningEffort
    ).toBe("low");
  });
  it("accepts request thinking for generation and context preview, and rejects malformed fields at both boundaries", () => {
    const command = {
      operationId: "operation",
      sessionId: "session",
      expectedSessionRevision: 1,
      targetNodeId: "user",
      agent: { id: "agent" },
      mode: "reply",
      thinkingOverride: { reasoningEffort: "" },
    };
    expect(generationCommand(command).thinkingOverride).toEqual({
      reasoningEffort: "",
    });
    const context = {
      requestId: "preview",
      sessionId: "session",
      targetNodeId: "user",
      pendingInput: { text: "", thinkingOverride: { thinkingEnabled: null } },
    };
    expect(
      validateContextPreview(context).pendingInput?.thinkingOverride
    ).toEqual({ thinkingEnabled: null });
    expect(() =>
      generationCommand({
        ...command,
        thinkingOverride: { thinkingEnabled: "false" },
      })
    ).toThrow();
    expect(() =>
      validateContextPreview({
        ...context,
        pendingInput: { thinkingOverride: { thinkingBudget: -1 } },
      })
    ).toThrow();
  });
  it.each([
    { thinkingEnabled: "false" },
    { thinkingBudget: -1 },
    { thinkingBudget: NaN },
    { maxTokens: Infinity },
    { reason: "high" },
    [],
  ])("rejects malformed thinking overrides %j", (value) => {
    expect(isThinkingOverride(value)).toBe(false);
  });
});
