// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { reactive } from "vue";
import { createBackgroundChannelClient } from "./background-channel-client";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import { getAppContext } from "../config/appContext";
import { inspectorHookRegistry } from "../tools/llm-inspector/core/hookRegistry";
import { createModuleLogger } from "../utils/logger";
const logger = createModuleLogger("BackgroundChannelClient");
/** Renderer supplies presentation identity and diagnostics; policy and credentials stay Worker-owned. */
export function createDesktopChannelClient() {
  return createBackgroundChannelClient({
    call: (method, payload) => backgroundJsRuntimeBridge.call(method, payload),
    getScope: () => ({ headers: { ...getAppContext() } }),
    inspector: {
      makeToolDiagnostics: (value) => reactive(value),
      enabled: () => inspectorHookRegistry.shouldCaptureInternal(),
      hooks: {
        onRequest: (event) => inspectorHookRegistry.triggerRequest(event),
        onResponse: (event) => inspectorHookRegistry.triggerResponse(event),
        onStream: (event) => inspectorHookRegistry.triggerStream(event),
        onError: (event) => inspectorHookRegistry.triggerError(event),
      },
    },
    warn: (error) => logger.warn("后台请求诊断或结果回执未完成", error),
  });
}
