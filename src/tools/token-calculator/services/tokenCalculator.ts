// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { tokenCalculatorEngine } from "@/shared/tokenizers/token-calculator-engine";
import { useTokenizerRegistryStore } from "../stores/tokenizerRegistryStore";
import { calculatorProxy } from "../worker/calculator.proxy";

export async function calculateTextTokens(text: string, modelId: string) {
  // The store starts loading the tokenizer snapshot needed by the worker.
  useTokenizerRegistryStore();
  const { profiles } = useLlmProfiles();
  const model = profiles.value
    .flatMap((profile) => profile.models ?? [])
    .find((model) => model.id === modelId);

  return calculatorProxy.calculateTokens(
    text,
    modelId,
    model?.tokenizerProfileId
  );
}

export function getAvailableTokenizers() {
  try {
    const store = useTokenizerRegistryStore();
    if (store.isLoaded) {
      return store.allProfiles
        .filter((profile) => profile.enabled !== false)
        .map((profile) => ({
          name: profile.id,
          description: profile.description || profile.name,
        }));
    }
  } catch {
    // The local engine can also supply the list outside a Pinia context.
  }
  return tokenCalculatorEngine.getAvailableTokenizers();
}
