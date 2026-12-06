// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { performGenerateTags } from "./tagGenerator";
import { DEFAULT_WORKSPACE_CONFIG } from "../../../shared/recall/defaults";
import type { LlmProfile } from "../../../types/llm-profiles";

function generate(result: unknown) {
  const sendRequest = vi.fn(async () => ({ content: JSON.stringify(result) }));
  const config = structuredClone(DEFAULT_WORKSPACE_CONFIG.tagGeneration);
  config.modelId = "profile:model";
  config.requestSettings = {
    ...config.requestSettings,
    timeout: 1,
    maxRetries: 0,
  };
  return {
    sendRequest,
    result: performGenerateTags({
      content: "source",
      config,
      profile: {} as LlmProfile,
      sendRequest,
    }),
  };
}

it("returns validated names and weights, including an empty selection", async () => {
  const generated = generate({ tags: [{ name: " 中文 ", weight: 0.9 }] });
  await expect(generated.result).resolves.toEqual([
    { name: "中文", weight: 0.9 },
  ]);
  expect(generated.sendRequest).toHaveBeenCalledWith(
    expect.objectContaining({
      stream: false,
      jsonResult: expect.objectContaining({ name: "recall_tags" }),
    })
  );
  await expect(generate({ tags: [] }).result).resolves.toEqual([]);
});

it.each([
  [{ name: "tag", weight: 0.5 }],
  { tags: [null] },
  { tags: [{ name: "tag", weight: "0.5" }] },
  { tags: [{ name: "tag", weight: 1.5 }] },
  { tags: [{ name: " ", weight: 0.5 }] },
  { tags: [], explanation: "extra" },
])(
  "rejects malformed generated tags before storing them: %j",
  async (result) => {
    await expect(generate(result).result).rejects.toThrow();
  }
);
