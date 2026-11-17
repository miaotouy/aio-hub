// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MacroRegistry } from "../runtime/registry";
import {
  MacroPhase,
  MacroType,
} from "../../../../shared/chat/macros/definitions";

/** Both the renderer and Bun resolve the same macro against their theme snapshot. */
export function registerCssVariableMacros(
  registry: MacroRegistry,
  getValue: (name: string) => string
): void {
  registry.register({
    name: "cssvar",
    type: MacroType.FUNCTION,
    phase: MacroPhase.POST_PROCESS,
    description: "获取 CSS 自定义属性（变量）的当前实际值",
    example: "{{cssvar::--primary-color}} 或 {{cssvar::primary-color}}",
    acceptsArgs: true,
    argCount: 1,
    priority: 120,
    supported: true,
    contextFree: true,
    execute: (_context, args) => {
      const name = args?.[0]?.trim();
      if (!name) return "(缺少变量名)";
      const normalized = name.startsWith("--") ? name : "--" + name;
      return getValue(normalized).trim() || "(未定义: " + normalized + ")";
    },
  });
}
