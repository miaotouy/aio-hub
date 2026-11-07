// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const DEFAULT_TOOL_APPROVAL_TIMEOUT_MS = 60_000;
export const MIN_TOOL_APPROVAL_TIMEOUT_SECONDS = 5;
export const MAX_TOOL_APPROVAL_TIMEOUT_SECONDS = 24 * 60 * 60;
/** Saved UI settings and the backend owner share the same timeout bounds. */
export function configuredApprovalTimeoutMs(value: unknown): number {
  const seconds = Number(value);
  return Number.isFinite(seconds)
    ? Math.min(
        MAX_TOOL_APPROVAL_TIMEOUT_SECONDS,
        Math.max(MIN_TOOL_APPROVAL_TIMEOUT_SECONDS, seconds)
      ) * 1000
    : DEFAULT_TOOL_APPROVAL_TIMEOUT_MS;
}
