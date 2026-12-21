// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS } from "./default-settings";
import { normalizeContinuationSettings } from "../../llm-apis/continuation";
import { normalizeInputToolbarLayout } from "./input-toolbar";
import { normalizeMessageToolbarLayout } from "./message-toolbar";
import { toolDisplayPreferences } from "./tool-display";
import { ContextDependencyError } from "./context-errors";
import type { ChatSettings } from "./types/settings";
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export function mergeContextDefaults(
  base: unknown,
  saved: unknown,
  label = "聊天设置"
): unknown {
  if (saved === undefined || saved === null) return structuredClone(base);
  if (
    base !== undefined &&
    base !== null &&
    (Array.isArray(base)
      ? !Array.isArray(saved)
      : typeof saved !== typeof base || (object(base) && !object(saved)))
  )
    throw new ContextDependencyError(label + "格式无效，请重新保存设置");
  if (!object(base) || !object(saved)) return structuredClone(saved);
  const result = Object.create(null) as Record<string, unknown>;
  for (const key of new Set([...Object.keys(base), ...Object.keys(saved)])) {
    if (["__proto__", "constructor", "prototype"].includes(key)) continue;
    result[key] = mergeContextDefaults(base[key], saved[key], label);
  }
  return result;
}

/** Shared normalization for saved execution settings and window projections. */
export function normalizeChatSettings(value: unknown): ChatSettings {
  if (!object(value)) throw new ContextDependencyError("聊天设置需要对象");
  const known = Object.fromEntries(
    Object.keys(DEFAULT_SETTINGS)
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, value[key]])
  );
  const settings = mergeContextDefaults(
    DEFAULT_SETTINGS,
    known
  ) as ChatSettings;
  settings.continuation = normalizeContinuationSettings(settings.continuation);
  for (const ids of [settings.worldbookIds, settings.quickActionSetIds])
    if (
      !Array.isArray(ids) ||
      ids.some((id) => typeof id !== "string" || !id || id.length > 128)
    )
      throw new ContextDependencyError("聊天设置中的绑定标识无效，请重新选择");
  if (
    !["combined", "chained"].includes(settings.uiPreferences.queueReplyMode) ||
    !["fixed", "exponential"].includes(settings.requestSettings.retryMode)
  )
    throw new ContextDependencyError("聊天队列或重试模式无效，请重新选择");
  const ui = object(value.uiPreferences) ? value.uiPreferences : {};
  if (object(ui.bubbleLayout) && ui.bubbleLayout.mode === "compact") {
    settings.uiPreferences.bubbleLayout.mode = "card";
    settings.uiPreferences.bubbleLayout.continuous = true;
  }
  settings.uiPreferences.inputToolbar = normalizeInputToolbarLayout(
    ui.inputToolbar
  );
  settings.uiPreferences.messageToolbar = normalizeMessageToolbarLayout(
    ui.messageToolbar
  );
  const toolDisplay = toolDisplayPreferences(settings.uiPreferences);
  delete settings.uiPreferences.defaultToolCallCollapsed;
  if (Object.keys(toolDisplay).length) {
    settings.uiPreferences.toolDisplay = toolDisplay;
  } else {
    delete settings.uiPreferences.toolDisplay;
  }
  return JSON.parse(JSON.stringify(settings)) as ChatSettings;
}
