// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "@/services/backend-tools-client";
import { createToolRequestExecutor } from "./request-executor";
export type { ExecutorOptions } from "./request-executor";
/** Renderer observation keeps accepted task lifetime in Bun. */
export const executeToolRequests =
  createToolRequestExecutor(backendToolsClient);
