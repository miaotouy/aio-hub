import { afterEach, describe, expect, it, vi } from "vitest";
import type { LlmProfile } from "@/types/llm-profiles";
import "../../services/browser-embedding-client";
import { callEmbeddingApi } from "../embedding";
import type { EmbeddingResponse } from "../embedding-types";
import { desktopLlmTransport } from "../transports/desktop";

const { getHostCapability, sendEmbedding } = vi.hoisted(() => ({
  getHostCapability: vi.fn(),
  sendEmbedding: vi.fn(),
}));
vi.mock("../../platform/core/capabilities", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../platform/core/capabilities")
  >()),
  getHostCapability,
}));
vi.mock("../../services/desktop-channel-client", () => ({
  createDesktopChannelClient: () => ({ sendEmbedding }),
}));

afterEach(() => {
  getHostCapability.mockReset();
  sendEmbedding.mockReset();
  vi.restoreAllMocks();
});

describe("shared Embedding facade", () => {
  it("routes desktop requests through the owning background channel", async () => {
    getHostCapability.mockReturnValue({ available: true });
    const profile = createProfile("openai", "https://api.openai.com");
    const options = {
      modelId: "text-embedding-3-small",
      input: "hello",
      dimensions: 256,
    };
    const context = { toolId: "recall", purpose: "embedding" };
    const response = {
      object: "list",
      model: options.modelId,
      data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
      usage: { promptTokens: 3, totalTokens: 3 },
    } satisfies EmbeddingResponse;
    sendEmbedding.mockResolvedValue(response);
    await expect(callEmbeddingApi(profile, options, context)).resolves.toEqual(
      response
    );
    expect(sendEmbedding).toHaveBeenCalledExactlyOnceWith(
      profile.id,
      options,
      context
    );
  });

  it("routes browser OpenAI embeddings through the shared transport", async () => {
    getHostCapability.mockReturnValue({ available: false });
    const profile = createProfile("openai", "https://api.openai.com");
    const send = vi.spyOn(desktopLlmTransport, "send").mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: {},
      body: chunks({
        data: [{ index: 0, embedding: [0.1, 0.2] }],
        model: "text-embedding-3-small",
        usage: { prompt_tokens: 3, total_tokens: 3 },
      }),
    });

    const result = await callEmbeddingApi(profile, {
      modelId: "text-embedding-3-small",
      input: "hello",
      dimensions: 256,
    });

    expect(send.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        url: "https://api.openai.com/v1/embeddings",
        body: {
          kind: "json",
          value: {
            model: "text-embedding-3-small",
            input: "hello",
            dimensions: 256,
          },
        },
      })
    );
    expect(result.data[0].embedding).toEqual([0.1, 0.2]);
  });

  it("routes Vertex embeddings with configured project and location", async () => {
    getHostCapability.mockReturnValue({ available: false });
    const profile = createProfile(
      "vertexai",
      "https://us-central1-aiplatform.googleapis.com"
    );
    profile.options = { projectId: "aio-project", location: "us-central1" };
    const send = vi.spyOn(desktopLlmTransport, "send").mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: {},
      body: chunks({
        predictions: [{ embeddings: { values: [0.3, 0.4] } }],
      }),
    });

    const result = await callEmbeddingApi(profile, {
      modelId: "text-embedding-005",
      input: "hello",
      taskType: "RETRIEVAL_QUERY",
    });

    expect(send.mock.calls[0][0].url).toBe(
      "https://us-central1-aiplatform.googleapis.com/v1/projects/aio-project/locations/us-central1/publishers/google/models/text-embedding-005:predict"
    );
    expect(result.data[0].embedding).toEqual([0.3, 0.4]);
  });
});

function createProfile(type: LlmProfile["type"], baseUrl: string): LlmProfile {
  return {
    id: `${type}-profile`,
    name: type,
    type,
    baseUrl,
    apiKeys: ["test-key"],
    enabled: true,
    models: [],
  };
}

async function* chunks(value: unknown) {
  yield new TextEncoder().encode(JSON.stringify(value));
}
