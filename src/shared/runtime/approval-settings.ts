// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_DECISION_CHANNEL_SETTINGS,
  type DecisionChannelSettings,
} from "../../services/decision-arbiter/types";
export interface ApprovalSettingsSnapshot {
  config: DecisionChannelSettings;
  revision: string;
}
export interface ApprovalSettingsSave {
  operationId: string;
  expectedRevision: string;
  config: DecisionChannelSettings;
}
/** Project declared fields; the repository preserves unknown legacy fields. */
export function normalizeApprovalSettings(
  raw: unknown,
  full = false
): DecisionChannelSettings {
  const invalid = (): never => {
    throw Error("审批模型设置字段无效，请检查后重试");
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
  const input = raw as Record<string, unknown>,
    defaults = DEFAULT_DECISION_CHANNEL_SETTINGS;
  if (
    full &&
    (Object.keys(input).some(
      (key) => !Object.prototype.hasOwnProperty.call(defaults, key)
    ) ||
      Object.keys(defaults).some((key) => input[key] === undefined))
  )
    invalid();
  const config = Object.fromEntries(
    Object.entries(defaults).map(([key, value]) => [
      key,
      input[key] === undefined ? value : input[key],
    ])
  ) as unknown as DecisionChannelSettings;
  if (
    !["jev", "llm"].includes(config.engine) ||
    (config.profileId !== null &&
      (typeof config.profileId !== "string" ||
        !config.profileId.trim() ||
        config.profileId.length > 1024)) ||
    typeof config.model !== "string" ||
    config.model.length > 4096 ||
    !Number.isSafeInteger(config.timeoutMs) ||
    config.timeoutMs < 500 ||
    config.timeoutMs > 2147483647 ||
    !Number.isSafeInteger(config.maxConcurrency) ||
    config.maxConcurrency < 1 ||
    !Number.isSafeInteger(config.maxRetries) ||
    config.maxRetries < 0 ||
    config.maxRetries > 10 ||
    typeof config.llmInstructions !== "string" ||
    config.llmInstructions.length > 1024 * 1024
  )
    invalid();
  return structuredClone(config);
}
