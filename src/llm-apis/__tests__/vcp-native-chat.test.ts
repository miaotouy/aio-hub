import { describe, expect, it } from "vitest";
import { resolveModelExecution } from "@aiohub/llm-core";
import { normalizeLlmProfile } from "../configuration/profiles";
import type { LlmProfile } from "../../types/llm-profiles";
import { resolveProbeTarget } from "../../views/Settings/llm-service/probe/endpoint-options";
import { executeClaudeChat } from "../adapters/anthropic/chat-executor";
import { executeGeminiChat } from "../adapters/gemini/chat-executor";
import { executeOpenAiResponses } from "../adapters/openai/responses-executor";

const vcp: LlmProfile = {
  id: "gateway",
  name: "Gateway",
  enabled: true,
  type: "vcp",
  icon: "/model-icons/vcpchat.png",
  models: [],
  baseUrl: "http://localhost:6505/proxy/v1/",
  apiKeys: ["gateway-key"],
  customEndpoints: { chatCompletions: "legacy/chat" },
};

describe("VCP native chat endpoints", () => {
  it.each([
    [
      "anthropic-messages",
      executeClaudeChat,
      "/proxy/v1/messages",
      { content: [{ type: "text", text: "OK" }] },
    ],
    [
      "gemini-generate-content",
      executeGeminiChat,
      "/proxy/v1beta/models/model:generateContent",
      { candidates: [{ content: { parts: [{ text: "OK" }] } }] },
    ],
    [
      "openai-responses",
      executeOpenAiResponses,
      "/proxy/v1/responses",
      {
        output: [
          { type: "message", content: [{ type: "output_text", text: "OK" }] },
        ],
      },
    ],
  ] as const)(
    "uses the same authenticated %s endpoint for chat and explicit probes",
    async (adapterId, execute, path, reply) => {
      const { effectiveProfile } = resolveModelExecution({
        profile: vcp,
        operation: "chat",
        model: { id: "model", routing: { bindings: { chat: { adapterId } } } },
      });
      for (const profile of [
        effectiveProfile,
        normalizeLlmProfile(resolveProbeTarget(vcp, adapterId).profile),
      ]) {
        expect(profile.type).toBe(effectiveProfile.type);
        const response = await execute(
          profile,
          {
            profileId: vcp.id,
            modelId: "model",
            messages: [{ role: "user", content: "test" }],
          },
          {
            resolveCustomHeaders: () => ({}),
            transport: {
              async send(request) {
                expect(request.url).toBe(`http://localhost:6505${path}`);
                expect(request.headers.Authorization).toBe(
                  "Bearer gateway-key"
                );
                expect(
                  request.headers["x-goog-api-key"] ??
                    request.headers["x-api-key"]
                ).toBeUndefined();
                return {
                  status: 200,
                  statusText: "OK",
                  headers: {},
                  body: (async function* () {
                    yield new TextEncoder().encode(JSON.stringify(reply));
                  })(),
                };
              },
            },
          }
        );
        expect(response.content).toBe("OK");
      }
    }
  );
});
