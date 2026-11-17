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
 * CSS 变量宏集合
 * 提供实时读取 CSS 自定义属性值的能力
 */

import type { MacroRegistry } from "../../../../backend/chat/macro-engine/runtime/registry";
import { registerCssVariableMacros as register } from "../../../../backend/chat/macro-engine/macros/css-variables";

export function registerCssVariableMacros(registry: MacroRegistry): void {
  register(registry, (name) =>
    getComputedStyle(document.documentElement).getPropertyValue(name)
  );
}
