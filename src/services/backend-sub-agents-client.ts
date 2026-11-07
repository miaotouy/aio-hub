// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createSubAgentClient } from "../shared/runtime/sub-agents";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import { SubAgentTaskProjection } from "./sub-agent-task-projection";
export const backendSubAgentsClient = createSubAgentClient({
  call: (method, payload) => backgroundJsRuntimeBridge.call(method, payload),
});
export const subAgentTasks = new SubAgentTaskProjection(backendSubAgentsClient);
