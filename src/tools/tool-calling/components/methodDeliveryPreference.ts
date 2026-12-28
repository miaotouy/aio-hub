// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolCallConfig } from "@/shared/agents/types";

export { supportsMethodDelivery } from "@/shared/tool-calling/native-directory";

export type MethodDeliveryPreference = "off" | "deferred" | "always";

export function setMethodDeliveryPreference(
  config: ToolCallConfig,
  toolId: string,
  methodName: string,
  value: MethodDeliveryPreference
) {
  const key = `${toolId}_${methodName}`;
  (config.methodToggles ??= {})[key] = value !== "off";
  if (value !== "off") (config.methodDelivery ??= {})[key] = value;
}
