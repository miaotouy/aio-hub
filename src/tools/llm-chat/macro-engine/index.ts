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

/**
 * 宏引擎入口
 * 统一导出所有宏引擎相关的类型和函数
 */

export { MacroProcessor } from "./MacroProcessor";
export type {
  MacroProcessResult,
  MacroValidationResult,
} from "../../../backend/chat/macro-engine/runtime/processor";

export { MacroRegistry } from "./MacroRegistry";
export { MacroPhase, MacroType } from "../../../shared/chat/macros/definitions";
export type { MacroDefinition } from "../../../shared/chat/macros/definitions";

export { createMacroContext, extractContextFromSession } from "../../../shared/chat/macros/context";
export type { MacroContext } from "../../../shared/chat/macros/context";

// 导入宏注册中心
import { MacroRegistry } from "./MacroRegistry";

import * as system from "@/platform/native/os";
import { getVersion } from "@/platform/native/app";
import { createModuleLogger } from "@/utils/logger";
import { createToolDiscoveryService } from "@/tools/tool-calling/core/discovery";

// 注册所有内置宏
import { registerCoreMacros } from "../../../backend/chat/macro-engine/macros/core";
import { registerDateTimeMacros } from "../../../backend/chat/macro-engine/macros/datetime";
import { registerVariableMacros } from "../../../backend/chat/macro-engine/macros/variables";
import { registerFunctionMacros } from "../../../backend/chat/macro-engine/macros/functions";
import { backendSessionsClient } from "@/services/backend-sessions-client";
import { registerSystemMacros } from "../../../backend/chat/macro-engine/macros/system";
import { registerAssetMacros } from "../../../backend/chat/macro-engine/macros/assets";
import { registerToolMacros } from "../../../backend/chat/macro-engine/macros/tools";
import { registerRecallMacros } from "../../../backend/chat/macro-engine/macros/recall";
import { registerKnowledgeMacros } from "./macros/knowledge";
import { registerCssVariableMacros } from "./macros/cssVariables";

/**
 * 初始化宏引擎（注册所有内置宏）
 */
export function initializeMacroEngine(): void {
  const registry = MacroRegistry.getInstance();

  // 清空现有注册（避免重复）
  registry.clear();

  // 注册所有内置宏
  registerCoreMacros(registry);
  registerDateTimeMacros(registry);
  registerVariableMacros(registry);
  registerFunctionMacros(registry);
  registerSystemMacros(registry, {
    ...system,
    workspacePath: (id) => backendSessionsClient.workspace(id),
    getVersion,
    logger: createModuleLogger("llm-chat/macros/system"),
  });
  registerAssetMacros(registry);
  registerToolMacros(registry, createToolDiscoveryService());
  registerRecallMacros(registry);
  registerKnowledgeMacros(registry);
  registerCssVariableMacros(registry);
}
