// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createVcpToolClient } from "../shared/vcp/tool-client";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import { backendToolsClient } from "./backend-tools-client";
import { createModuleLogger } from "../utils/logger";
const logger = createModuleLogger("vcp/tool-client");
export const vcpToolClient = createVcpToolClient(
  { call: (method, params) => backgroundJsRuntimeBridge.call(method, params) },
  backendToolsClient,
  (error) => logger.warn("取消分布式工具任务失败", error)
);
