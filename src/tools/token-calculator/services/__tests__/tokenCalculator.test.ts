// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { expect, it, vi } from "vitest";

const { useTokenizerRegistryStore, calculateTokens } = vi.hoisted(() => ({
  useTokenizerRegistryStore: vi.fn(),
  calculateTokens: vi.fn(),
}));

vi.mock("../../stores/tokenizerRegistryStore", () => ({
  useTokenizerRegistryStore,
}));
vi.mock("../../worker/calculator.proxy", () => ({
  calculatorProxy: { calculateTokens },
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({
    profiles: {
      value: [{ models: [{ id: "model", tokenizerProfileId: "user.explicit" }] }],
    },
  }),
}));

import { calculateTextTokens, getAvailableTokenizers } from "../tokenCalculator";

it("uses the model's saved tokenizer for text counts", async () => {
  const result = {
    count: 7,
    rawCount: 3,
    isEstimated: false,
    tokenizerProfileId: "user.explicit",
  };
  calculateTokens.mockResolvedValueOnce(result);

  expect(await calculateTextTokens("hello", "model")).toEqual(result);
  expect(calculateTokens).toHaveBeenCalledWith("hello", "model", "user.explicit");
});

it("lists enabled built-in and imported tokenizers with their display labels", () => {
  useTokenizerRegistryStore.mockReturnValueOnce({
    isLoaded: true,
    allProfiles: [
      { id: "gpt4o", name: "OpenAI", description: "OpenAI o200k" },
      { id: "user.custom", name: "Custom" },
      { id: "user.disabled", name: "Disabled", enabled: false },
    ],
  });

  expect(getAvailableTokenizers()).toEqual([
    { name: "gpt4o", description: "OpenAI o200k" },
    { name: "user.custom", description: "Custom" },
  ]);
});
