import { describe, expect, it } from "vitest";
import { resolveModelExecution } from "@aiohub/llm-core";
import type { LlmProfile } from "../../types/llm-profiles";
import { executeClaudeChat } from "../adapters/anthropic/chat-executor";
import { executeGeminiChat } from "../adapters/gemini/chat-executor";
import { executeOpenAiResponses } from "../adapters/openai/responses-executor";

const profile: LlmProfile = {
  id: "gateway",
  name: "Gateway",
  enabled: true,
  type: "new-api",
  models: [],
  baseUrl: "https://gateway.example",
  apiKeys: [],
  customEndpoints: { chatCompletions: "/tenant/chat/completions" },
};

describe.each([
  {
    adapterId: "anthropic-messages",
    type: "claude",
    endpoint: "anthropicMessages",
    defaultPath: "/v1/messages",
    execute: executeClaudeChat,
    reply: { content: [{ type: "text", text: "OK" }] },
  },
  {
    adapterId: "gemini-generate-content",
    type: "gemini",
    endpoint: "geminiGenerateContent",
    defaultPath: "/v1beta/models/model:generateContent",
    execute: executeGeminiChat,
    reply: { candidates: [{ content: { parts: [{ text: "OK" }] } }] },
  },
  {
    adapterId: "openai-responses",
    type: "openai-responses",
    endpoint: "responses",
    defaultPath: "/v1/responses",
    execute: executeOpenAiResponses,
    reply: {
      output: [
        { type: "message", content: [{ type: "output_text", text: "OK" }] },
      ],
    },
  },
] as const)("$adapterId request endpoints", (protocol) => {
  const model = {
    id: "model",
    routing: {
      preferences: { chat: [protocol.adapterId] },
      supportedEndpointTypes: ["openai", protocol.adapterId],
    },
  };

  async function expectUrl(target: LlmProfile, expected: string) {
    let actualUrl: string | undefined;
    const response = await protocol.execute(
      target,
      {
        profileId: target.id,
        modelId: model.id,
        messages: [{ role: "user", content: "test" }],
      },
      {
        resolveCustomHeaders: () => ({}),
        transport: {
          async send(request) {
            actualUrl = request.url;
            return {
              status: 200,
              statusText: "OK",
              headers: {},
              body: (async function* () {
                yield new TextEncoder().encode(JSON.stringify(protocol.reply));
              })(),
            };
          },
        },
      }
    );
    expect(actualUrl).toBe(expected);
    expect(response.content).toBe("OK");
  }

  it("uses the native default endpoint after automatic protocol selection", async () => {
    const { effectiveProfile } = resolveModelExecution({
      profile,
      model,
      operation: "chat",
    });
    await expectUrl(
      effectiveProfile,
      `${profile.baseUrl}${protocol.defaultPath}`
    );
  });

  it("uses the protocol-specific channel endpoint and lets model bindings override it", async () => {
    const source = {
      ...profile,
      customEndpoints: {
        ...profile.customEndpoints,
        [protocol.endpoint]: "/tenant/native",
      },
    };
    const preferred = resolveModelExecution({
      profile: source,
      model,
      operation: "chat",
    });
    await expectUrl(
      preferred.effectiveProfile,
      `${profile.baseUrl}/tenant/native`
    );

    const bound = resolveModelExecution({
      profile: source,
      model: {
        ...model,
        routing: {
          ...model.routing,
          bindings: {
            chat: {
              adapterId: protocol.adapterId,
              endpoint: "https://model.example/native",
              source: "manual",
            },
          },
        },
      },
      operation: "chat",
    });
    await expectUrl(bound.effectiveProfile, "https://model.example/native");
  });

  it("preserves legacy custom endpoints on direct native channels", async () => {
    const { effectiveProfile } = resolveModelExecution({
      profile: { ...profile, type: protocol.type },
      model: { id: model.id },
      operation: "chat",
    });
    await expectUrl(
      effectiveProfile,
      `${profile.baseUrl}/tenant/chat/completions`
    );
  });
});
