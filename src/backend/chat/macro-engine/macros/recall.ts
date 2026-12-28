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

import type { MacroRegistry } from "../runtime/registry";
import {
  MacroPhase,
  MacroType,
} from "../../../../shared/chat/macros/definitions";
import type { MacroDefinition } from "../../../../shared/chat/macros/definitions";
import {
  buildRecallBindingPlaceholder,
  parseRecallMacroArgs,
} from "../../../../shared/chat/retrieval/recall-placeholder";

export function registerRecallMacros(registry: MacroRegistry): void {
  const macros: MacroDefinition[] = [
    {
      name: "recall",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description:
        "生成已启用思绪绑定的 Recall 占位符；参数使用 collection=<集合 ID> 等命名形式。",
      example: "{{recall}}",
      acceptsArgs: true,
      priority: 90,
      supported: true,
      contextFree: false,
      execute: (context, args) => {
        const config = context.agent?.recallConfig;
        if (!config?.enabled) return "";
        const options = parseRecallMacroArgs(args);
        const bindings = config.bindings.filter((binding) => binding.enabled);
        const selected = options.collection
          ? bindings.filter(
              (binding) => binding.recallId === options.collection
            )
          : bindings;
        if (options.collection && !selected.length) {
          return `（未找到思绪集: ${options.collection}）`;
        }
        return selected
          .map((binding) => {
            const placeholder = buildRecallBindingPlaceholder(binding, options);
            if (!placeholder) context.onPausedRecall?.(binding.recallId);
            return placeholder?.raw;
          })
          .filter(Boolean)
          .join("\n");
      },
    },
    {
      name: "recall_list",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "列出当前智能体已启用的思绪绑定。",
      example: "{{recall_list}}",
      acceptsArgs: false,
      priority: 100,
      supported: true,
      contextFree: false,
      execute: (context) => {
        const config = context.agent?.recallConfig;
        if (!config?.enabled) return "";
        const bindings = config.bindings.filter((binding) => binding.enabled);
        if (!bindings.length) return "未启用任何思绪集。";
        return bindings
          .map(
            (binding) =>
              `- [${binding.recallName}] ID=${binding.recallId}，preset=${binding.presetId ?? "继承全局预设"}`
          )
          .join("\n");
      },
    },
  ];
  registry.registerMany(macros);
}
