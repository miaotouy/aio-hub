// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export function convertMacros(text: string): string {
  if (!text) return text;
  return (
    text
      // 转换 <macro> 格式 (不区分大小写)
      .replace(/<char>/gi, "{{char}}")
      .replace(/<user>/gi, "{{user}}")
      .replace(/<persona>/gi, "{{persona}}")
      .replace(/<description>/gi, "{{description}}")
      .replace(/<scenario>/gi, "{{scenario}}")
      .replace(/<world>/gi, "{{world}}")
      // 转换 {{Macro}} 格式为小写，确保宏引擎能识别 (我们的宏引擎是大小写敏感的)
      .replace(/\{\{char\}\}/gi, "{{char}}")
      .replace(/\{\{user\}\}/gi, "{{user}}")
      .replace(/\{\{persona\}\}/gi, "{{persona}}")
      .replace(/\{\{description\}\}/gi, "{{description}}")
      .replace(/\{\{scenario\}\}/gi, "{{scenario}}")
      .replace(/\{\{world\}\}/gi, "{{world}}")
  );
}
