// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { backendToolsClient } from "./backend-tools-client";
import type { ToolArguments } from "@/shared/runtime/tools";
import { createModuleErrorHandler, ErrorLevel } from "@/utils/errorHandler";

const errorHandler = createModuleErrorHandler("services/executor");
export interface ToolCall<TParams = Record<string, unknown>> {
  service: string;
  method: string;
  params: TParams;
}
export type ServiceResult<TData = unknown, TError = Error> =
  { success: true; data: TData } | { success: false; error: TError };

/** Every desktop window submits to the same owner; view disposal only detaches observation. */
export async function execute<TData = unknown>(
  call: ToolCall
): Promise<ServiceResult<TData>> {
  try {
    const data = await backendToolsClient.execute<TData>(
      call.service,
      call.method,
      call.params as ToolArguments
    );
    return { success: true, data };
  } catch (error) {
    errorHandler.handle(error, {
      level: ErrorLevel.ERROR,
      userMessage: "工具调用失败，请检查工具状态后重试",
      context: { toolId: call.service, method: call.method },
    });
    return {
      success: false,
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }
}
export async function executeMany<TData = unknown>(
  calls: ToolCall[]
): Promise<ServiceResult<TData>[]> {
  return Promise.all(calls.map((call) => execute<TData>(call)));
}
