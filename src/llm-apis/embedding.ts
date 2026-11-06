// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { LlmProfile } from "../types/llm-profiles";
import type { EmbeddingRequestOptions } from "./embedding-types";
import { getHostCapability } from "../platform/core/capabilities";
import { createDesktopChannelClient } from "../services/desktop-channel-client";
import { executeConfiguredChannel } from "./channel-execution";
import { adapters } from "./adapters";
import { createEmbeddingRequestExecutor } from "./execution/embeddingRequestExecutor";

/** Unified Embedding entry point over shared model and channel routing. */
const sendLegacyEmbedding = createEmbeddingRequestExecutor({
  executeChannel: executeConfiguredChannel,
  getAdapter: (provider) => adapters[provider]?.embedding,
});

export function callEmbeddingApi(
  profile: LlmProfile,
  options: EmbeddingRequestOptions
) {
  return getHostCapability("backgroundJsRuntime").available
    ? createDesktopChannelClient().sendEmbedding(profile.id, options)
    : sendLegacyEmbedding(profile, options);
}

// 导出类型
export type {
  EmbeddingRequestOptions,
  EmbeddingResponse,
  EmbeddingTaskType,
} from "./embedding-types";
