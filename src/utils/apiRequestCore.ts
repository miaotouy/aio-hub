// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Template values are literal, including replacement metacharacters in credentials. */
function replacePlaceholders(
  template: string,
  variables: Record<string, unknown>
): string {
  let result = template || "";
  for (const [key, value] of Object.entries(variables)) {
    const escaped = `{{${key}}}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    result = result.replace(new RegExp(escaped, "g"), () => String(value));
  }
  return result;
}
export const buildUrl = replacePlaceholders;
export const buildBody = replacePlaceholders;
export function buildHeaders(
  headers: Record<string, string>,
  variables: Record<string, unknown>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      replacePlaceholders(value, variables),
    ])
  );
}
export function getValueByPath(value: any, path: string): any {
  const keys = path?.match(/([^[.\]]+)/g);
  if (!keys) return undefined;
  for (const key of keys) {
    if (value === null || value === undefined) return undefined;
    const index = parseInt(key, 10);
    value = Array.isArray(value) && !isNaN(index) ? value[index] : value[key];
  }
  return value;
}
