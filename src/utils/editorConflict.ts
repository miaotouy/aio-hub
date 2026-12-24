// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { deepEqual } from "@/utils/sync-helpers";
import { mergeAgentConfig } from "../shared/agents/config-merge";

export interface EditorDifference {
  key: string;
  mine: unknown;
  latest: unknown;
  conflict: boolean;
  local: boolean;
}
export interface EditorConflict {
  source: "file" | "saved";
  differences: EditorDifference[];
  error?: string;
}
export interface EditorVersion<T> {
  document: T;
  fileHash?: string;
}
export const editorCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export function editorConflictSource(error: unknown) {
  const code = (error as { code?: string })?.code;
  if (
    code === "AGENT_EXTERNAL_CHANGED" ||
    code === "USER_PROFILE_EXTERNAL_CHANGED"
  )
    return "file";
  if (
    code === "AGENT_REVISION_CONFLICT" ||
    code === "USER_PROFILE_REVISION_CONFLICT"
  )
    return "saved";
  return null;
}

// A model binding, preset tree or asset list must stay consistent with its companion fields.
const linked = [
  ["profileId", "modelId"],
  ["presetMessages", "presetGroups", "presetSources"],
  ["greetings", "defaultGreetingId"],
  ["assets", "assetGroups"],
];
const metadata = new Set([
  "id",
  "repositoryRevision",
  "createdAt",
  "lastUsedAt",
]);

/** Compare business fields against the exact snapshot that was opened. */
export function mergeEditorChanges<T extends object>(
  base: T,
  draft: T,
  latest: T
) {
  // AgentEditData always carries the model binding, including an empty selection.
  if ("profileId" in base && "modelId" in base)
    return mergeAgentConfig<T>(base, draft, latest);

  const original = base as Record<string, unknown>;
  const mine = draft as Record<string, unknown>;
  const remote = latest as Record<string, unknown>;
  const merged = { ...remote };
  const differences: EditorDifference[] = [];
  const keys = new Set([
    ...Object.keys(original),
    ...Object.keys(mine),
    ...Object.keys(remote),
  ]);
  for (const key of keys) {
    if (metadata.has(key)) continue;
    const group = linked.find((fields) => fields.includes(key)) ?? [key];
    const local = group.some((k) => !deepEqual(original[k], mine[k]));
    const other = group.some((k) => !deepEqual(original[k], remote[k]));
    for (const field of group) {
      keys.delete(field);
      if (deepEqual(mine[field], remote[field])) continue;
      if (local)
        Object.defineProperty(merged, field, {
          value: mine[field],
          writable: true,
          configurable: true,
          enumerable: true,
        });
      differences.push({
        key: field,
        mine: mine[field],
        latest: remote[field],
        conflict: local && other,
        local,
      });
    }
  }
  return {
    merged: merged as T,
    differences,
    overlaps: differences.some((row) => row.conflict),
  };
}
