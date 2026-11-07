// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { reactive } from "vue";
import { useLlmProfiles } from "../composables/useLlmProfiles";
import { useLlmKeyManager } from "../composables/useLlmKeyManager";
import { createModuleLogger } from "../utils/logger";
import { createModuleErrorHandler } from "../utils/errorHandler";
import { fetchWithTimeout } from "../llm-apis/common";
import { adapters } from "../llm-apis/adapters";
import { inspectorHookRegistry } from "../tools/llm-inspector/core/hookRegistry";
import { useVcpStore } from "../tools/vcp-connector/stores/vcpConnectorStore";
import { createModelRequestExecutor } from "../llm-apis/execution/modelRequestExecutor";

/** Explicit browser/test owner; desktop facades never fall back here after a Worker failure. */
export function createBrowserChannelClient() {
  const { profiles } = useLlmProfiles();
  return createModelRequestExecutor({
    getProfiles: () => profiles.value,
    getVcpWsUrl: () => useVcpStore().config.wsUrl,
    keys: useLlmKeyManager(),
    adapters,
    inspector: inspectorHookRegistry,
    makeToolDiagnostics: (value) => reactive(value),
    interruptFetch: fetchWithTimeout,
    logger: createModuleLogger("LlmRequest"),
    errors: createModuleErrorHandler("LlmRequest"),
  });
}
