// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmProfile } from "@/types/llm-profiles";
import { VectorCacheManager } from "../vectorCache";
import { calculateHash } from "@/utils/hash";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  load: vi.fn(),
  embedding: vi.fn(),
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock("@/platform/native/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/utils/configManager", () => ({
  createConfigManager: () => ({ load: mocks.load }),
}));
vi.mock("@/llm-apis/embedding", () => ({ callEmbeddingApi: mocks.embedding }));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => mocks.logger,
}));
vi.mock("../../stores/recallCollectionStore", () => ({
  useRecallCollectionStore: () => ({
    config: { cache: { embeddingCacheMaxItems: 12 } },
  }),
}));

const profile: LlmProfile = {
  id: "saved-embedding",
  name: "fixture",
  enabled: true,
  type: "openai-compatible",
  baseUrl: "https://fixture.invalid",
  apiKeys: [],
  models: [],
};
const scope = (modelId: string) =>
  calculateHash(
    JSON.stringify([profile.id, profile.type, profile.baseUrl, modelId])
  );

describe("Recall vector cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.load.mockResolvedValue({});
    mocks.invoke.mockResolvedValue(null);
    mocks.embedding.mockResolvedValue({
      data: [{ embedding: [0.1, 0.2] }],
    });
  });

  it("hydrates from the Rust cache and then serves the in-memory copy", async () => {
    mocks.invoke.mockResolvedValueOnce([0.8, 0.9]);
    const cache = new VectorCacheManager();

    await expect(cache.getVector("query", profile, "model-a")).resolves.toEqual(
      [0.8, 0.9]
    );
    await expect(cache.getVector("query", profile, "model-a")).resolves.toEqual(
      [0.8, 0.9]
    );

    expect(mocks.invoke).toHaveBeenCalledOnce();
    expect(mocks.invoke).toHaveBeenCalledWith("recall_get_embedding_cache", {
      modelId: await scope("model-a"),
      text: "query",
    });
    expect(mocks.embedding).not.toHaveBeenCalled();
    expect(cache.size).toBe(1);
  });

  it("isolates memory entries by model and persists generated vectors", async () => {
    mocks.embedding.mockImplementation(
      (_profile: unknown, request: { modelId: string }) =>
        Promise.resolve({
          data: [
            {
              embedding: request.modelId === "model-a" ? [1, 0] : [0, 1],
            },
          ],
        })
    );
    const cache = new VectorCacheManager();

    await expect(cache.getVector("same", profile, "model-a")).resolves.toEqual([
      1, 0,
    ]);
    await expect(cache.getVector("same", profile, "model-b")).resolves.toEqual([
      0, 1,
    ]);

    expect(mocks.embedding).toHaveBeenCalledTimes(2);
    expect(mocks.invoke).toHaveBeenCalledWith("recall_set_embedding_cache", {
      modelId: await scope("model-a"),
      text: "same",
      vector: [1, 0],
      maxItems: 12,
    });
    expect(mocks.invoke).toHaveBeenCalledWith("recall_set_embedding_cache", {
      modelId: await scope("model-b"),
      text: "same",
      vector: [0, 1],
      maxItems: 12,
    });
    expect(cache.size).toBe(2);
  });

  it("bounds frontend entries and isolates profiles in both cache tiers", async () => {
    const cache = new VectorCacheManager();
    for (let i = 0; i < 20; i++)
      await cache.getVector(String(i), profile, "model-a");
    expect(cache.size).toBe(12);
    await cache.getVector("19", { ...profile, id: "another-route" }, "model-a");
    const reads = mocks.invoke.mock.calls.filter(
      ([name]) => name === "recall_get_embedding_cache"
    );
    expect(reads[reads.length - 1][1].modelId).not.toBe(
      reads[reads.length - 2][1].modelId
    );
    expect(cache.size).toBe(12);
    cache.clear();
    expect(cache.size).toBe(0);
  });

  it("continues with the provider when the Rust cache read fails", async () => {
    mocks.invoke
      .mockRejectedValueOnce(new Error("backend unavailable"))
      .mockResolvedValueOnce(undefined);
    const cache = new VectorCacheManager();

    await expect(cache.getVector("query", profile, "model-a")).resolves.toEqual(
      [0.1, 0.2]
    );

    expect(mocks.logger.warn).toHaveBeenCalledWith(
      "从 Rust 后端获取 Embedding 缓存失败",
      expect.any(Error)
    );
    expect(mocks.embedding).toHaveBeenCalledOnce();
  });

  it("delegates virtual bindings to the channel facade and preserves actionable owner failures", async () => {
    const cache = new VectorCacheManager(),
      logical: LlmProfile = { ...profile, id: "logical", type: "virtual" };
    const failure = Object.assign(Error("binding unavailable"), {
      code: "CHANNEL_BINDING_INVALID",
    });
    mocks.embedding.mockRejectedValueOnce(failure);
    await expect(cache.getVector("query", logical, "model-a")).rejects.toBe(
      failure
    );
    expect(mocks.embedding).toHaveBeenCalledWith(
      logical,
      {
        modelId: "model-a",
        input: "query",
      },
      { toolId: "recall", purpose: "embedding" }
    );
    expect(cache.size).toBe(0);
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      "recall_set_embedding_cache",
      expect.anything()
    );
  });

  it("rejects empty vectors returned by the provider", async () => {
    mocks.embedding.mockResolvedValueOnce({ data: [] });
    const cache = new VectorCacheManager();
    await expect(cache.getVector("query", profile, "model-a")).rejects.toThrow(
      "获取向量为空"
    );
  });
});
