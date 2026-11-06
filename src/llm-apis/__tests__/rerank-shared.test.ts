// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { adapters } from "../adapters";
import { desktopLlmTransport } from "../transports/desktop";
import type { LlmProfile } from "../../types/llm-profiles";
afterEach(() => vi.restoreAllMocks());

it("keeps browser rerank on the shared provider wire implementation", async () => {
  const send = vi.spyOn(desktopLlmTransport, "send").mockResolvedValue({
    status: 200,
    statusText: "OK",
    headers: {},
    body: bytes(),
  });
  const profile: LlmProfile = {
    id: "p",
    name: "fixture",
    type: "openai-compatible",
    enabled: true,
    baseUrl: "https://fixture.invalid/v1",
    apiKeys: ["fixture-key"],
    customEndpoints: { rerank: "https://fixture.invalid/custom-rank" },
    models: [],
  };
  const result = await adapters["openai-compatible"]!.rerank!(profile, {
    profileId: "p",
    modelId: "ranker",
    rerankQuery: "question",
    rerankDocuments: ["first", "second"],
    rerankTopN: 1,
  });
  expect(send.mock.calls[0][0]).toMatchObject({
    url: "https://fixture.invalid/custom-rank",
    body: {
      kind: "json",
      value: {
        model: "ranker",
        query: "question",
        documents: ["first", "second"],
        top_n: 1,
      },
    },
  });
  expect(result.rerank?.results).toEqual([
    { index: 1, relevanceScore: 0.9, document: undefined },
  ]);
});
async function* bytes() {
  yield new TextEncoder().encode(
    JSON.stringify({ results: [{ index: 1, relevance_score: 0.9 }] })
  );
}
