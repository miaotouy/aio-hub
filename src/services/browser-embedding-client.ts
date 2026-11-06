// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { executeConfiguredChannel } from "../llm-apis/channel-execution";
import { createEmbeddingRequestExecutor } from "../llm-apis/execution/embeddingRequestExecutor";
import { adapters } from "../llm-apis/adapters";
/** Explicit browser/test adaptation over shared channel and provider execution. */
export const sendBrowserEmbedding = createEmbeddingRequestExecutor({
  executeChannel: executeConfiguredChannel,
  getAdapter: (provider) => adapters[provider]?.embedding,
});
