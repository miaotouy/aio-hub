// Copyright 2025-2026 miaotouy(Github@miaotouy)
import type {
  InputToolbarActionId,
  InputToolbarLayout,
  InputToolbarStatusId,
} from "./types/input-toolbar";
import { INPUT_TOOLBAR_LAYOUT_VERSION } from "./types/input-toolbar";

export const INPUT_TOOLBAR_ACTION_IDS: InputToolbarActionId[] = [
  "attachment",
  "stickers",
  "text-attachment",
  "temporary-model",
  "knowledge",
  "macro",
  "slash-commands",
  "streaming",
  "sessions",
  "new-session",
  "search",
  "agent-parameters",
  "tool-settings",
  "complete",
  "continuation-model",
  "translate",
  "compress",
  "convert-paths",
  "cleanup-placeholders",
  "analyze-context",
  "cut-draft",
  "paste-draft",
  "expand",
  "unlock-height",
  "input-settings",
];

export const INPUT_TOOLBAR_STATUS_IDS: InputToolbarStatusId[] = [
  "continuation-model",
  "temporary-model",
  "thinking-control",
  "canvas",
  "input-tokens",
  "context-tokens",
];

function defaultStatusLayout() {
  return {
    statusIds: [...INPUT_TOOLBAR_STATUS_IDS],
    groupQuickActionsBySet: false,
  };
}

export function createCompactToolbarLayout(): InputToolbarLayout {
  return {
    version: INPUT_TOOLBAR_LAYOUT_VERSION,
    ...defaultStatusLayout(),
    pinnedActionIds: [
      "attachment",
      "stickers",
      "temporary-model",
      "knowledge",
      "slash-commands",
      "search",
      "agent-parameters",
    ],
  };
}

export function createBalancedToolbarLayout(): InputToolbarLayout {
  const layout = createCompactToolbarLayout();
  layout.pinnedActionIds.push(
    "new-session",
    "sessions",
    "tool-settings",
    "expand",
    "convert-paths",
    "input-settings"
  );
  return layout;
}

export function createLegacyToolbarLayout(): InputToolbarLayout {
  return {
    version: INPUT_TOOLBAR_LAYOUT_VERSION,
    ...defaultStatusLayout(),
    pinnedActionIds: [
      "streaming",
      "macro",
      "attachment",
      "stickers",
      "knowledge",
      "sessions",
      "temporary-model",
      "tool-settings",
      "search",
      "agent-parameters",
      "input-settings",
      "expand",
    ],
  };
}

export function createFullToolbarLayout(): InputToolbarLayout {
  return {
    version: INPUT_TOOLBAR_LAYOUT_VERSION,
    ...defaultStatusLayout(),
    pinnedActionIds: [...INPUT_TOOLBAR_ACTION_IDS],
  };
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** v2 新增的固定入口：仅补进 v1 及更早版本保存的布局，用户之后的显式移除不会被撤销。 */
const V2_PINNED_ACTIONS = ["search", "agent-parameters"];

const V3_DEFAULT_STATUS_IDS = [
  "continuation-model",
  "temporary-model",
  "thinking-control",
  "canvas",
  "context-tokens",
  "input-tokens",
];

function upgradePinnedActions(ids: string[], sourceVersion: number): string[] {
  const upgraded =
    sourceVersion < 2 ? [...new Set([...ids, ...V2_PINNED_ACTIONS])] : ids;
  const attachment = upgraded.indexOf("attachment");
  if (sourceVersion < 5 && attachment >= 0 && !upgraded.includes("stickers")) {
    upgraded.splice(attachment + 1, 0, "stickers");
  }
  return upgraded;
}

export function normalizeInputToolbarLayout(
  value: unknown,
  fallback: InputToolbarLayout = createCompactToolbarLayout()
): InputToolbarLayout {
  const source = record(value);
  const normalizeIds = (value: unknown, fallbackIds: string[]) => [
    ...new Set(
      (Array.isArray(value) ? value : fallbackIds).filter(
        (id): id is string => typeof id === "string" && id.length > 0
      )
    ),
  ];
  const sourceVersion = typeof source.version === "number" ? source.version : 1;
  const pinnedActionIds = normalizeIds(
    source.pinnedActionIds,
    fallback.pinnedActionIds
  );
  return {
    version: INPUT_TOOLBAR_LAYOUT_VERSION,
    pinnedActionIds: upgradePinnedActions(pinnedActionIds, sourceVersion),
    statusIds: (() => {
      const ids = normalizeIds(source.statusIds, fallback.statusIds);
      if (sourceVersion < 3 && !ids.includes("thinking-control")) {
        const index = ids.indexOf("temporary-model");
        ids.splice(
          index >= 0 ? index + 1 : Math.max(0, ids.indexOf("context-tokens")),
          0,
          "thinking-control"
        );
      }
      if (
        sourceVersion < 4 &&
        ids.length === V3_DEFAULT_STATUS_IDS.length &&
        ids.every((id, index) => id === V3_DEFAULT_STATUS_IDS[index])
      ) {
        return [...INPUT_TOOLBAR_STATUS_IDS];
      }
      return ids;
    })(),
    groupQuickActionsBySet:
      typeof source.groupQuickActionsBySet === "boolean"
        ? source.groupQuickActionsBySet
        : fallback.groupQuickActionsBySet,
  };
}

/** Only persisted old settings take the legacy fallback; fresh configs use createDefault. */
export function mergeInputToolbarLayout(
  value: unknown,
  legacyInputSettings?: unknown
): InputToolbarLayout {
  const fallback =
    value === undefined
      ? createLegacyToolbarLayout()
      : createCompactToolbarLayout();
  const legacy = record(legacyInputSettings);
  if (legacy.showTokenUsage === false) {
    fallback.statusIds = fallback.statusIds.filter(
      (id) => id !== "context-tokens" && id !== "input-tokens"
    );
  }
  if (typeof legacy.groupQuickActionsBySet === "boolean") {
    fallback.groupQuickActionsBySet = legacy.groupQuickActionsBySet;
  }
  return normalizeInputToolbarLayout(value, fallback);
}

export function partitionToolbarActions<
  T extends { id: string; visible?: boolean },
>(
  actions: readonly T[],
  pinnedIds: readonly string[]
): { pinned: T[]; menu: T[] } {
  const available = actions.filter((action) => action.visible !== false);
  const byId = new Map(available.map((action) => [action.id, action]));
  const pinned = [...new Set(pinnedIds)].flatMap((id) =>
    byId.has(id) ? [byId.get(id)!] : []
  );
  const selected = new Set(pinned.map((action) => action.id));
  return {
    pinned,
    menu: available.filter((action) => !selected.has(action.id)),
  };
}

/** Reserve one tool for the always-visible more menu. */
export function visibleToolbarActionCount(
  width: number,
  count: number,
  toolWidth = 32,
  gap = 2
): number {
  if (toolWidth <= 0) return 0;
  const capacity = Math.floor((width - toolWidth) / (toolWidth + gap));
  return Math.min(count, Math.max(0, capacity));
}

/** Reorder the visible subset while preserving filtered and unknown IDs in their slots. */
export function reorderToolbarIds(
  ids: readonly string[],
  orderedIds: readonly string[]
): string[] {
  const visibleIds = new Set(orderedIds);
  let index = 0;
  return ids.map((id) => (visibleIds.has(id) ? orderedIds[index++] : id));
}
