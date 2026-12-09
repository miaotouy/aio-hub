import { describe, expect, it, vi } from "vitest";
import { isReactive } from "vue";
import { callEmbeddingApi } from "@/llm-apis/embedding";
import type { EmbeddingResponse } from "@/llm-apis/embedding-types";
import type { EmbeddingModelTarget } from "../useEmbeddingModelOptions";
import {
  buildEmbeddingCacheScopeKey,
  hashEmbeddingInput,
  useEmbeddingCache,
} from "../useEmbeddingCache";

vi.mock("@/llm-apis/embedding", () => ({ callEmbeddingApi: vi.fn() }));

const target: EmbeddingModelTarget = {
  combo: "local:embed",
  label: "Local Embedding",
  modelId: "embed",
  profile: {
    id: "local",
    name: "Local",
    type: "openai-compatible",
    baseUrl: "http://127.0.0.1/v1",
    apiKeys: [],
    enabled: true,
    models: [],
  },
};

function response(
  rows: Array<[index: number, embedding: number[]]>
): EmbeddingResponse {
  return {
    object: "list",
    model: target.modelId,
    data: rows.map(([index, embedding]) => ({
      object: "embedding",
      index,
      embedding,
    })),
    usage: { promptTokens: 0, totalTokens: 0 },
  };
}

describe("embedding cache contract", () => {
  it("returns a complete oversized batch while retaining only the configured vector budget", async () => {
    const { embedTexts, embeddingCache } = useEmbeddingCache(16, 2);
    vi.mocked(callEmbeddingApi).mockResolvedValueOnce(
      response([
        [0, [1, 0]],
        [1, [0, 1]],
        [2, [1, 1]],
      ])
    );
    const result = await embedTexts(target, ["a", "b", "c"]);
    expect(result?.embeddings).toEqual([
      [1, 0],
      [0, 1],
      [1, 1],
    ]);
    expect(
      [...embeddingCache.value.values()].flatMap((cache) => [...cache.values()])
    ).toEqual([[1, 1]]);
    expect(isReactive(result!.embeddings[0])).toBe(false);
  });
  it("isolates dimensions, task types, encodings and adapter contracts", () => {
    const base = buildEmbeddingCacheScopeKey(
      target,
      { dimensions: 1024, taskType: "RETRIEVAL_QUERY" },
      { adapterContractVersion: 1, inputKind: "query" }
    );
    expect(
      buildEmbeddingCacheScopeKey(
        target,
        { dimensions: 1024, taskType: "RETRIEVAL_DOCUMENT" },
        { adapterContractVersion: 1, inputKind: "document" }
      )
    ).not.toBe(base);
    expect(
      buildEmbeddingCacheScopeKey(
        target,
        { dimensions: 1536, taskType: "RETRIEVAL_QUERY" },
        { adapterContractVersion: 1, inputKind: "query" }
      )
    ).not.toBe(base);
    expect(
      buildEmbeddingCacheScopeKey(
        target,
        { dimensions: 1024, taskType: "RETRIEVAL_QUERY" },
        { adapterContractVersion: 2, inputKind: "query" }
      )
    ).not.toBe(base);
  });

  it.each([{ baseUrl: "http://127.0.0.2/v1" }, { type: "ollama" as const }])(
    "refreshes vectors when the same profile changes to %j",
    async (change) => {
      const { embedTexts } = useEmbeddingCache();
      vi.mocked(callEmbeddingApi)
        .mockResolvedValueOnce(response([[0, [1, 0]]]))
        .mockResolvedValueOnce(response([[0, [0, 1]]]));
      await embedTexts(target, ["alpha"]);
      const changed = {
        ...target,
        profile: { ...target.profile, ...change },
      };
      expect(await embedTexts(changed, ["alpha"])).toMatchObject({
        embeddings: [[0, 1]],
        cacheHits: 0,
      });
    }
  );

  it("keeps same-name models on separate profiles cached independently even at the same address", async () => {
    const { embedTexts } = useEmbeddingCache();
    const other = {
      ...target,
      combo: "other:embed",
      profile: { ...target.profile, id: "other" },
    };
    vi.mocked(callEmbeddingApi)
      .mockResolvedValueOnce(response([[0, [1, 0]]]))
      .mockResolvedValueOnce(response([[0, [0, 1]]]));
    await embedTexts(target, ["alpha"]);
    expect(await embedTexts(other, ["alpha"])).toMatchObject({
      embeddings: [[0, 1]],
      cacheHits: 0,
    });
    expect(await embedTexts(target, ["alpha"])).toMatchObject({
      embeddings: [[1, 0]],
      cacheHits: 1,
    });
    expect(await embedTexts(other, ["alpha"])).toMatchObject({
      embeddings: [[0, 1]],
      cacheHits: 1,
    });
  });

  it("uses deterministic content hashes instead of raw cache keys", async () => {
    expect(await hashEmbeddingInput("same text")).toBe(
      await hashEmbeddingInput("same text")
    );
    expect(await hashEmbeddingInput("same text")).not.toBe(
      await hashEmbeddingInput("other text")
    );
  });

  it("matches shuffled embeddings to the uncached inputs by response index", async () => {
    const { embedTexts } = useEmbeddingCache();
    vi.mocked(callEmbeddingApi)
      .mockResolvedValueOnce(response([[0, [1, 0]]]))
      .mockResolvedValueOnce(
        response([
          [1, [-1, 0]],
          [0, [0, 1]],
        ])
      );

    await embedTexts(target, ["alpha"]);
    expect(
      await embedTexts(target, ["bravo", "alpha", "charlie"])
    ).toMatchObject({
      embeddings: [
        [0, 1],
        [1, 0],
        [-1, 0],
      ],
      cacheHits: 1,
    });
  });

  it("allows retrying the whole batch after duplicate response indices", async () => {
    const { embedTexts } = useEmbeddingCache();
    vi.mocked(callEmbeddingApi)
      .mockResolvedValueOnce(
        response([
          [0, [1, 0]],
          [0, [0, 1]],
        ])
      )
      .mockResolvedValueOnce(
        response([
          [0, [1, 0]],
          [1, [0, 1]],
        ])
      );

    expect(await embedTexts(target, ["alpha", "bravo"])).toBeNull();
    expect(await embedTexts(target, ["alpha", "bravo"])).toMatchObject({
      embeddings: [
        [1, 0],
        [0, 1],
      ],
      cacheHits: 0,
    });
  });
});
