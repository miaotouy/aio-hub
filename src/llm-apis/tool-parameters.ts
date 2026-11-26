// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

const toolParameters = new Set([
  "tools",
  "toolChoice",
  "tool_choice",
  "parallelToolCalls",
  "parallel_tool_calls",
  "toolConfig",
  "tool_config",
  "functions",
  "function_call",
]);

/** Remove manual declarations when the chat plan has elected to send no function schemas. */
export function omitNativeToolParameters<T extends object>(options: T): T {
  const withoutTools = (value: object) =>
    Object.fromEntries(
      Object.entries(value).filter(([key]) => !toolParameters.has(key))
    );
  const result = withoutTools(options);
  for (const key of ["extraBody", "extra_body"]) {
    const extra = result[key];
    if (extra && typeof extra === "object" && !Array.isArray(extra))
      result[key] = withoutTools(extra);
  }
  return result as T;
}
