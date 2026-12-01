// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createBackgroundChannelClient } from "./background-channel-client";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import { getAppContext } from "../config/appContext";
import { createModuleLogger } from "../utils/logger";
const logger = createModuleLogger("BackgroundChannelClient");
/** Renderer supplies presentation identity and diagnostics; policy and credentials stay Worker-owned. */
export function createDesktopChannelClient() {
  return createBackgroundChannelClient({
    call: (method, payload) => backgroundJsRuntimeBridge.call(method, payload),
    getScope: () => ({ headers: { ...getAppContext() } }),
    warn: (error) => logger.warn("后台请求诊断或结果回执未完成", error),
  });
}
