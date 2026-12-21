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

// 插件后台与窗口共用的声明。运行时导出与 aiohub-sdk-shim.js 保持一致。
export type {
  ServiceMetadata,
  MethodMetadata,
  MethodParameter,
  ToolContext,
} from "./types";
export type {
  JsPluginExport,
  PluginContext,
  PluginManifest,
  PluginSettingsAPI,
  PluginEnvironmentAPI,
  PluginStorageAPI,
} from "./plugin-types";
import { pluginManager as manager } from "./plugin-manager";
import { backendToolsClient } from "./backend-tools-client";
import type { ToolArguments } from "../shared/runtime/tools";
import type { ToolCall } from "./executor";

/** 只读查询直接返回结果，避免轮询产生任务记录。 */
export function query<T = unknown>({
  service,
  method,
  params,
}: ToolCall): Promise<T> {
  return backendToolsClient.query<T>(service, method, params as ToolArguments);
}

export const pluginManager = {
  getPlugin: (id: string) => manager.getPlugin(id),
  createPluginContext: (id: string) => manager.createPluginContext(id),
};
export { execute, executeMany } from "./executor";
export {
  open as openDialog,
  save as saveDialog,
} from "@/platform/native/dialog";
export { customMessage } from "@/utils/customMessage";
export { createModuleErrorHandler, ErrorLevel } from "@/utils/errorHandler";
export { createModuleLogger } from "@/utils/logger";
export { useTheme } from "@/composables/useTheme";
export { useLlmProfiles } from "@/composables/useLlmProfiles";
export { useLlmRequest } from "@/composables/useLlmRequest";
export { useImageFileInteraction } from "@/composables/useFileInteraction";
export { useSendToChat } from "@/composables/useSendToChat";
export { useOcrRunner, useOcrExtensions } from "@/tools/smart-ocr/platform";
