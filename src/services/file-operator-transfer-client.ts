// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createFileTransferClient } from "../shared/file-operator/transfer-client";
import { backendToolsClient } from "./backend-tools-client";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import { createModuleLogger } from "../utils/logger";
const logger = createModuleLogger("file-operator/transfer-client");
export const fileTransferClient = createFileTransferClient(
  {
    call: (method, payload) => backgroundJsRuntimeBridge.call(method, payload),
  },
  backendToolsClient,
  (error) => logger.warn("文件外传资源释放请求失败", error)
);
