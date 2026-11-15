import { describe, expect, it, vi } from "vitest";
import type { SystemOneResponse } from "@aiohub/llm-core";
import type { EmbeddingRequestOptions } from "@/llm-apis/embedding-types";
import type { LlmAdapter } from "@/llm-apis/adapters";
import type { LlmProfile } from "@/types/llm-profiles";
import { createChannelProbeService } from "../channel-probe-service";
vi.mock("@/platform/core/capabilities", () => ({
  getHostCapability: () => ({ available: false }),
}));

function profile(modelIds = ["chat-model"]): LlmProfile {
  return {
    id: "profile-1",
    name: "Test",
    type: "openai",
    baseUrl: "https://example.com",
    apiKeys: ["profile-key"],
    enabled: false,
    models: modelIds.map((id) => ({ id, name: id })),
  };
}

describe("createChannelProbeService", () => {
  it("executes against an immutable snapshot and explicit key", async () => {
    const source = profile();
    let receivedProfile: LlmProfile | undefined;
    const adapter: LlmAdapter = {
      chat: vi.fn(async (value, options) => {
        receivedProfile = value;
        options.transportObserver?.onResponseStart?.({
          requestId: options.requestId!,
          status: 200,
          statusText: "OK",
          headers: {},
          startedAt: 2,
        });
        return { content: "ok" };
      }),
    };
    let clock = 0;
    const service = createChannelProbeService({
      adapters: { openai: adapter },
      now: () => 1,
      monotonicNow: () => (clock += 10),
    });

    const result = await service.probe({
      kind: "key",
      profile: source,
      modelId: "chat-model",
      apiKey: "explicit-key",
    });

    expect(result).toMatchObject({
      success: true,
      firstByteMs: 10,
      endpointType: "openai-chat",
    });
    expect(receivedProfile).not.toBe(source);
    expect(receivedProfile?.apiKeys).toEqual(["explicit-key"]);
    expect(source.apiKeys).toEqual(["profile-key"]);
  });

  it("returns a semantic failure for an empty canonical response", async () => {
    const service = createChannelProbeService({
      adapters: { openai: { chat: vi.fn(async () => ({ content: "" })) } },
    });
    const result = await service.probe({
      kind: "inference",
      profile: profile(),
      modelId: "chat-model",
    });
    expect(result).toMatchObject({
      success: false,
      phase: "semantic-validation",
      category: "provider",
      endpointType: "openai-chat",
    });
  });

  it.each([
    ["openai-chat", "openai-compatible", "chatCompletions", true],
    ["openai-responses", "openai-responses", "responses", true],
    ["anthropic-messages", "claude", "anthropicMessages", true],
    ["gemini-generate-content", "gemini", "geminiGenerateContent", true],
  ] as const)(
    "routes %s through its formal adapter with an immutable endpoint snapshot",
    async (endpointType, providerType, endpointKey, expectedStream) => {
      const source = profile();
      source.customEndpoints = {
        chatCompletions: "/legacy/chat",
        responses: "/custom/responses",
        anthropicMessages: "/custom/messages",
        geminiGenerateContent: "/custom/models/{model}:generateContent",
      };
      let receivedProfile: LlmProfile | undefined;
      let receivedStream: boolean | undefined;
      const chat = vi.fn(async (value: LlmProfile, options) => {
        receivedProfile = value;
        receivedStream = options.stream;
        options.onStream?.("ok");
        return { content: "ok" };
      });
      const service = createChannelProbeService({
        adapters: { [providerType]: { chat } },
      });

      const result = await service.probe({
        kind: "inference",
        profile: source,
        modelId: "chat-model",
        endpointType,
        stream: true,
      });

      expect(result).toMatchObject({ success: true, endpointType });
      expect(receivedProfile?.type).toBe(providerType);
      expect(receivedProfile?.customEndpoints?.[endpointKey]).toBe(
        source.customEndpoints[endpointKey]
      );
      expect(receivedStream).toBe(expectedStream);
      expect(source.type).toBe("openai");
      expect(source.customEndpoints.chatCompletions).toBe("/legacy/chat");
    }
  );

  it("forces non-streaming endpoint plans and marks the selected endpoint", async () => {
    const source = profile(["embedding-model"]);
    const embedding = vi.fn(async (_value, options) => ({
      model: options.modelId,
      data: [{ index: 0, object: "embedding" as const, embedding: [0.1, 0.2] }],
      usage: { promptTokens: 1, totalTokens: 1 },
      object: "list" as const,
    }));
    const service = createChannelProbeService({
      adapters: { "openai-compatible": { chat: vi.fn(), embedding } },
    });

    const result = await service.probe({
      kind: "inference",
      profile: source,
      modelId: "embedding-model",
      endpointType: "embeddings",
      stream: true,
    });

    expect(result).toMatchObject({
      success: true,
      capability: "embedding",
      endpointType: "embeddings",
    });
    expect(embedding).toHaveBeenCalledOnce();
  });

  it("keeps batch concurrency bounded and result order stable", async () => {
    let active = 0;
    let maximum = 0;
    const adapter: LlmAdapter = {
      chat: vi.fn(async (_profile, options) => {
        active += 1;
        maximum = Math.max(maximum, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return { content: options.modelId };
      }),
    };
    const service = createChannelProbeService({
      adapters: { openai: adapter },
    });
    const modelIds = ["a", "b", "c", "d", "e"];
    const results = await service.probeBatch({
      profile: profile(modelIds),
      modelIds,
      concurrency: 2,
    });
    expect(maximum).toBe(2);
    expect(results.map((result) => result.modelId)).toEqual(modelIds);
    expect(results.every((result) => result.success)).toBe(true);
  });

  it("passes the endpoint through a batch and labels unstarted cancellations", async () => {
    const controller = new AbortController();
    const adapter: LlmAdapter = {
      chat: vi.fn(async (_value, options) => {
        controller.abort();
        return { content: options.modelId };
      }),
    };
    const service = createChannelProbeService({
      adapters: { "openai-responses": adapter },
      now: () => 42,
    });

    const results = await service.probeBatch({
      profile: profile(["a", "b", "c"]),
      modelIds: ["a", "b", "c"],
      concurrency: 1,
      endpointType: "openai-responses",
      signal: controller.signal,
    });

    expect(results.map((result) => result.endpointType)).toEqual([
      "openai-responses",
      "openai-responses",
      "openai-responses",
    ]);
    expect(results.map((result) => result.category)).toEqual([
      undefined,
      "cancelled",
      "cancelled",
    ]);
  });

  it("does not route video models through chat", async () => {
    const source = profile(["video"]);
    source.models[0].capabilities = { videoGeneration: true };
    const chat = vi.fn(async () => ({ content: "wrong" }));
    const service = createChannelProbeService({
      adapters: { openai: { chat } },
    });
    const result = await service.probe({
      kind: "inference",
      profile: source,
      modelId: "video",
    });
    expect(result.category).toBe("unsupported-capability");
    expect(chat).not.toHaveBeenCalled();
  });

  it.each([
    { endpointType: "auto" as const, expected: "typesafe-system-one" },
    {
      endpointType: "openrouter-decisions" as const,
      expected: "openrouter-decisions",
    },
  ])(
    "resolves decision probes using persisted routes or the explicit $endpointType override",
    async ({ endpointType, expected }) => {
      const source = profile(["decision-model"]);
      source.type = "openrouter";
      source.models[0].capabilities = { decision: true };
      source.models[0].routing = {
        bindings: {
          decision: { adapterId: "typesafe-system-one", source: "manual" },
        },
      };
      const callSystemOne = vi.fn(
        async (..._args: unknown[]): Promise<SystemOneResponse> => ({
          model: "decision-model",
          answers: {
            reachable: {
              type: "choice",
              choice: "yes",
              probabilities: { yes: 1 },
              confidence: 0.9,
            },
          },
          usage: { inputTokens: 3, outputTokens: 2 },
        })
      );
      const service = createChannelProbeService({ callSystemOne });
      const result = await service.probe({
        kind: "inference",
        profile: source,
        modelId: "decision-model",
        endpointType,
      });
      expect(result).toMatchObject({
        success: true,
        capability: "decision",
        endpointType: expected,
      });
      expect(callSystemOne.mock.calls[0][1]).toMatchObject({
        adapterId: expected,
      });
    }
  );

  it("probes decision models through the System One executor", async () => {
    const source = profile(["jev-1.13.0"]);
    source.type = "typesafe";
    source.models[0].capabilities = { decision: true };
    const chat = vi.fn(async () => ({ content: "wrong" }));
    const callSystemOne = vi.fn(async (): Promise<SystemOneResponse> => ({
      model: "jev-1.13.0",
      answers: {
        reachable: {
          type: "choice",
          choice: "yes",
          probabilities: { yes: 1 },
          confidence: 0.9,
        },
      },
      usage: { inputTokens: 3, outputTokens: 2 },
    }));
    const service = createChannelProbeService({
      adapters: { typesafe: { chat } },
      callSystemOne,
    });

    const result = await service.probe({
      kind: "inference",
      profile: source,
      modelId: "jev-1.13.0",
    });

    expect(result).toMatchObject({
      success: true,
      capability: "decision",
      endpointType: "typesafe-system-one",
    });
    expect(callSystemOne).toHaveBeenCalledOnce();
    expect(chat).not.toHaveBeenCalled();
  });
});

it("uses background drafts for endpoint-overridden chat, embedding and rerank probes", async () => {
  for (const endpointType of [
    "openai-chat",
    "embeddings",
    "jina-rerank",
  ] as const) {
    const source = profile(["probe-model"]);
    source.models[0].routing = {
      bindings: {
        chat: { adapterId: "anthropic-messages", endpoint: "/wrong-anthropic" },
      },
    };
    source.customEndpoints = {
      chatCompletions: "/draft/chat",
      embeddings: "/draft/embedding",
      rerank: "/draft/rerank",
    };
    const sendProbeRequest = vi.fn(async (_profile, options) => {
      options.onStream?.("Hello");
      return endpointType === "jina-rerank"
        ? {
            content: "ranked",
            rerank: { results: [{ index: 0, relevanceScore: 0.8 }] },
          }
        : { content: "Hello" };
    });
    const sendProbeEmbedding = vi.fn(
      async (_profile: LlmProfile, _options: EmbeddingRequestOptions) => ({
        object: "list" as const,
        model: "probe-model",
        data: [
          { object: "embedding" as const, index: 0, embedding: [0.1, 0.2] },
        ],
        usage: { promptTokens: 1, totalTokens: 1 },
      })
    );
    const service = createChannelProbeService({
      background: { sendProbeRequest, sendProbeEmbedding },
      adapters: {},
    });
    const result = await service.probe({
      kind: "inference",
      profile: source,
      modelId: "probe-model",
      apiKey: "explicit-draft-key",
      endpointType,
      stream: true,
    });
    expect(result.success).toBe(true);
    const received = (
      endpointType === "embeddings" ? sendProbeEmbedding : sendProbeRequest
    ).mock.calls[0][0];
    expect(received.apiKeys).toEqual(["explicit-draft-key"]);
    if (endpointType === "embeddings")
      expect(sendProbeEmbedding.mock.calls[0][1]).not.toHaveProperty("apiKey");
    expect(received.models[0].routing).toBeUndefined();
    expect(received.customEndpoints).toEqual(source.customEndpoints);
    expect(source.apiKeys).toEqual(["profile-key"]);
    expect(source.models[0].routing).toBeDefined();
  }
});

it.each(["typesafe-system-one", "openrouter-decisions"] as const)(
  "executes the %s probe through an isolated background draft",
  async (endpointType) => {
    const source = profile(["decision-model"]);
    source.models[0].capabilities = { decision: true };
    source.models[0].routing = {
      bindings: {
        decision: {
          adapterId:
            endpointType === "typesafe-system-one"
              ? "openrouter-decisions"
              : "typesafe-system-one",
          endpoint: "/stale",
        },
      },
    };
    source.customEndpoints = {
      systemOne: "/draft/systemone",
      decisions: "/draft/decisions",
    };
    const sendProbeRequest = vi.fn(async (_profile, _options) => ({
      content: "decided",
      decision: {
        model: "decision-model",
        answers: {
          reachable: {
            type: "choice" as const,
            choice: "yes",
            probabilities: { yes: 1 },
            confidence: 0.9,
          },
        },
        usage: { inputTokens: 3, outputTokens: 2 },
      },
    }));
    const callSystemOne = vi.fn();
    const service = createChannelProbeService({
      background: { sendProbeRequest, sendProbeEmbedding: vi.fn() },
      callSystemOne,
    });
    const result = await service.probe({
      kind: "inference",
      profile: source,
      modelId: "decision-model",
      endpointType,
      apiKey: "explicit-draft-key",
    });
    expect(result).toMatchObject({
      success: true,
      capability: "decision",
      endpointType,
      usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
    });
    const [draft, input] = sendProbeRequest.mock.calls[0];
    expect(draft.apiKeys).toEqual(["explicit-draft-key"]);
    expect(draft.models[0].routing).toBeUndefined();
    expect(draft.customEndpoints).toEqual(source.customEndpoints);
    expect(input.decisionInput.questions).toHaveProperty("reachable");
    expect(input.decisionInput.state).toEqual({ probe: "connectivity-check" });
    expect(callSystemOne).not.toHaveBeenCalled();
    expect(source.models[0].routing).toBeDefined();
  }
);

// Protect costly probe consent and keep desktop media requests in the isolated draft.
it.each(["image", "audio"] as const)(
  "requires consent and executes the %s probe through a background draft",
  async (capability) => {
    const source = profile(["media-model"]);
    source.models[0].capabilities = {
      imageGeneration: capability === "image",
      audioGeneration: capability === "audio",
    };
    const sendProbeRequest = vi.fn(async () =>
      capability === "image"
        ? { content: "", images: [{ b64_json: "cGljdHVyZQ==" }] }
        : { content: "", audioData: new ArrayBuffer(8) }
    );
    const service = createChannelProbeService({
      background: { sendProbeRequest, sendProbeEmbedding: vi.fn() },
      adapters: {},
    });
    const request = {
      kind: "inference" as const,
      profile: source,
      modelId: "media-model",
      capability,
      apiKey: "draft-media-key",
    };
    const refused = await service.probe(request);
    expect(refused.success).toBe(false);
    expect(sendProbeRequest).not.toHaveBeenCalled();
    const result = await service.probe({ ...request, allowCostlyMedia: true });
    expect(result).toMatchObject({ success: true, capability });
    expect(sendProbeRequest).toHaveBeenCalledOnce();
    const [draft, input] = sendProbeRequest.mock.calls[0] as unknown as [
      LlmProfile,
      { prompt: string; modelId: string },
    ];
    expect(draft.apiKeys).toEqual(["draft-media-key"]);
    expect(input.modelId).toBe("media-model");
    expect(input.prompt.length).toBeGreaterThan(0);
    expect(source.apiKeys).toEqual(["profile-key"]);
  }
);

// Auto probes hand unresolved draft bindings to the owner; the returned attempt labels the actual protocol.
it("uses the owner's decision route and never falls back after an owner error", async () => {
  const source = profile(["decision-model"]);
  source.type = "aggregate-compatible";
  source.models[0].capabilities = { decision: true };
  const callSystemOne = vi.fn();
  const sendProbeRequest = vi.fn(
    async (_profile: LlmProfile, _options: unknown) => ({
      content: "decided",
      decision: {
        model: "decision-model",
        answers: {
          reachable: {
            type: "choice" as const,
            choice: "yes",
            probabilities: { yes: 1 },
            confidence: 0.9,
          },
        },
        usage: { inputTokens: 3, outputTokens: 2 },
      },
      channelExecution: {
        requested: { profileId: source.id, modelId: "decision-model" },
        actual: { profileId: source.id, modelId: "decision-model" },
        operation: "decision" as const,
        attempts: [
          {
            profileId: source.id,
            modelId: "decision-model",
            adapterId: "typesafe-system-one",
            startedAt: 1,
            durationMs: 1,
            status: "success" as const,
          },
        ],
      },
    })
  );
  const service = createChannelProbeService({
    background: { sendProbeRequest, sendProbeEmbedding: vi.fn() },
    adapters: {},
    callSystemOne,
  });
  const request = {
    kind: "inference" as const,
    profile: source,
    modelId: "decision-model",
  };
  expect(await service.probe(request)).toMatchObject({
    success: true,
    endpointType: "typesafe-system-one",
  });
  expect(sendProbeRequest.mock.calls[0][0]).toMatchObject({
    type: "aggregate-compatible",
    models: source.models,
  });
  sendProbeRequest.mockRejectedValueOnce(
    Object.assign(new Error("Choose a protocol"), {
      name: "UnresolvedModelRouteError",
    })
  );
  expect(await service.probe(request)).toMatchObject({
    success: false,
    category: "configuration",
    phase: "prepare",
  });
  expect(callSystemOne).not.toHaveBeenCalled();
});

it("binds delayed key requests to the original destination and stops remaining dispatch on cancellation", async () => {
  const source = profile();
  const keys = ["fixture-key-a", "fixture-key-b", "fixture-key-c"];
  const received: Array<{ url: string; key: string | undefined }> = [];
  let finishFirst!: () => void;
  const controller = new AbortController();
  const service = createChannelProbeService({
    adapters: {
      openai: {
        chat: async (value) => {
          received.push({ url: value.baseUrl, key: value.apiKeys[0] });
          if (received.length === 1)
            await new Promise<void>((resolve) => {
              finishFirst = resolve;
            });
          else controller.abort();
          return { content: "ok" };
        },
      },
    },
  });
  const pending = service.probeKeyBatch({
    profile: source,
    modelId: "chat-model",
    keys,
    signal: controller.signal,
  });
  await vi.waitFor(() => expect(received).toHaveLength(1));
  source.id = "other-channel";
  source.baseUrl = "https://other.example";
  source.apiKeys = ["other-key"];
  keys[1] = "mutated-key";
  finishFirst();
  await pending;
  expect(received).toEqual([
    { url: "https://example.com", key: "fixture-key-a" },
    { url: "https://example.com", key: "fixture-key-b" },
  ]);
});
