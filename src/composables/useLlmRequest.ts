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

import { getHostCapability } from "../platform/core/capabilities";
import { createDesktopChannelClient } from "../services/desktop-channel-client";
import { getRequestOperation } from "../llm-apis/execution/channelRequestExecutor";
import type {
  LlmRequestOptions,
  MediaGenerationOptions,
} from "../llm-apis/types";
import { reactive } from "vue";
import { useLlmProfiles } from "./useLlmProfiles";
import { useLlmKeyManager } from "./useLlmKeyManager";
import { createModuleLogger } from "../utils/logger";
import { createModuleErrorHandler } from "../utils/errorHandler";
import { fetchWithTimeout } from "../llm-apis/common";
import { adapters } from "../llm-apis/adapters";
import { inspectorHookRegistry } from "../tools/llm-inspector/core/hookRegistry";
import { useVcpStore } from "../tools/vcp-connector/stores/vcpConnectorStore";
import { createModelRequestExecutor } from "../llm-apis/execution/modelRequestExecutor";
import { createChannelRoutingSnapshot } from "../llm-apis/execution/channelRoutingSnapshot";
import { resolveBackgroundChannelCandidates } from "../services/background-js-runtime-bridge";

const logger = createModuleLogger("LlmRequest");
const errorHandler = createModuleErrorHandler("LlmRequest");

/** Desktop chat, rerank and transcription requests execute in the application Worker; staged consumers keep their current adapter. */
export function useLlmRequest() {
  const { profiles } = useLlmProfiles();
  const background = createDesktopChannelClient();
  let legacy: ReturnType<typeof createModelRequestExecutor> | undefined;
  const getLegacy = () =>
    (legacy ??= createModelRequestExecutor({
      getProfiles: () => profiles.value,
      resolveChannelCandidates: async (input) => {
        const routingProfiles = createChannelRoutingSnapshot(input.profiles);
        const profile = routingProfiles.find(
          (candidate) => candidate.id === input.profile.id
        );
        if (!profile) throw new Error("渠道配置已变化，请重试");
        return resolveBackgroundChannelCandidates({
          profileId: profile.id,
          profiles: [...routingProfiles],
          modelId: input.modelId,
          operation: input.operation,
          requiredCapabilities: input.requiredCapabilities
            ? [...input.requiredCapabilities]
            : undefined,
          allowDisabledProfile: input.allowDisabledProfile,
        });
      },
      getVcpWsUrl: () => useVcpStore().config.wsUrl,
      keys: useLlmKeyManager(),
      adapters,
      inspector: inspectorHookRegistry,
      makeToolDiagnostics: (value) => reactive(value),
      interruptFetch: fetchWithTimeout,
      logger,
      errors: errorHandler,
    }));
  return {
    sendRequest(options: LlmRequestOptions | MediaGenerationOptions) {
      const profile = profiles.value.find(
        (item) => item.id === options.profileId
      );
      const hasPrompt = "prompt" in options && options.prompt !== undefined;
      if (
        !getHostCapability("backgroundJsRuntime").available ||
        hasPrompt ||
        !["chat", "rerank", "transcription", "decision"].includes(
          getRequestOperation(options, profile)
        )
      )
        return getLegacy().sendRequest(options);
      return background.sendRequest(options as LlmRequestOptions);
    },
    getNetworkStrategy: (profileId: string) =>
      profiles.value.find((item) => item.id === profileId)?.networkStrategy ??
      "auto",
  };
}
