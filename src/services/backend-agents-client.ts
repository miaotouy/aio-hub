// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createAgentRepositoryClient } from "@/shared/runtime/agents";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
export const backendAgentsClient = createAgentRepositoryClient({
  call: (method, payload) => backgroundJsRuntimeBridge.call(method, payload),
});
