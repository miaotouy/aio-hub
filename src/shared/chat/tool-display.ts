// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export type ToolDisplayMode = "expanded" | "collapsed";
export type RecordDisplayMode = ToolDisplayMode | "writing";
export type FailureDisplayMode = ToolDisplayMode | "summary";
export interface ToolDisplayPreferences {
  tool?: ToolDisplayMode;
  record?: RecordDisplayMode;
  failure?: FailureDisplayMode;
  tools?: Record<
    string,
    {
      mode?: RecordDisplayMode;
      methods?: Record<string, RecordDisplayMode>;
    }
  >;
}
export interface ToolDisplayContext {
  global?: ToolDisplayPreferences;
  agent?: ToolDisplayPreferences;
}
interface DisplaySource {
  toolDisplay?: ToolDisplayPreferences;
  defaultToolCallCollapsed?: boolean;
}

/** Missing preferences stay missing: an editor can remove an override to resume inheritance. */
export function toolDisplayPreferences(
  source?: DisplaySource
): ToolDisplayPreferences {
  if (source?.toolDisplay) return source.toolDisplay;
  if (typeof source?.defaultToolCallCollapsed !== "boolean") return {};
  return { tool: source.defaultToolCallCollapsed ? "collapsed" : "expanded" };
}

// Static presentation metadata also works for history when the tool is offline.
// Use registered identities only; display names and generated function aliases can change.
type Presentation =
  | { kind: "tool"; recommended?: ToolDisplayMode }
  | { kind: "diary" | "recall"; recommended?: RecordDisplayMode };
const diary = { kind: "diary", recommended: "expanded" } as const;
const recall = { kind: "recall", recommended: "expanded" } as const;
const declarations: Record<string, Record<string, Presentation>> = {
  "vcp:DailyNote": { create: diary, update: diary },
  "recall-basic": { upsertEntry: recall, updateEntryContent: recall },
};
function declaration(toolId?: string, methodName?: string) {
  if (toolId && methodName) return declarations[toolId]?.[methodName];
}
export function nativeRecordKind(toolId?: string, methodName?: string) {
  const kind = declaration(toolId, methodName)?.kind;
  if (kind === "diary" || kind === "recall") return kind;
}

interface DisplayTarget {
  toolId?: string;
  methodName?: string;
  kind: "tool" | "record";
  writing?: boolean;
  failed?: boolean;
}

/** Resolve one card. Manual choices belong to the viewport, never to persisted preferences. */
export function resolveToolDisplay(
  context: ToolDisplayContext | undefined,
  target: DisplayTarget
) {
  const { toolId, methodName, kind, writing, failed } = target;
  const { agent, global } = context ?? {};
  const tool = toolId ? agent?.tools?.[toolId] : undefined;
  const method = methodName ? tool?.methods?.[methodName] : undefined;
  const declared = declaration(toolId, methodName);
  const recommendation =
    declared && (declared.kind === "tool") === (kind === "tool")
      ? declared.recommended
      : undefined;
  const valid = (value?: RecordDisplayMode) =>
    value === "expanded" ||
    value === "collapsed" ||
    (kind === "record" && value === "writing")
      ? value
      : undefined;
  const mode =
    valid(method) ??
    valid(tool?.mode) ??
    (failed
      ? (agent?.failure ?? global?.failure ?? "summary")
      : (valid(agent?.[kind]) ??
        valid(global?.[kind]) ??
        recommendation ??
        (kind === "record" ? "expanded" : "collapsed")));
  return {
    collapsed: mode === "writing" ? !writing && !failed : mode !== "expanded",
    showError: mode === "summary",
  };
}
