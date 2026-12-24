// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

type Fields = Record<string, unknown>;
type MergeValue = { value: unknown; conflict: boolean };

const metadata = new Set([
  "id",
  "createdAt",
  "repositoryRevision",
  "shortId",
  "lastUsedAt",
]);
const linked = [
  ["profileId", "modelId"],
  ["presetMessages", "presetGroups", "presetSources"],
  ["greetings", "defaultGreetingId"],
  ["assets", "assetGroups"],
];

function isObject(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function get(fields: Fields | undefined, key: string): unknown {
  return fields && Object.prototype.hasOwnProperty.call(fields, key)
    ? fields[key]
    : undefined;
}

function keys(...objects: Fields[]) {
  return new Set(objects.flatMap((object) => Object.keys(object)));
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, i) => equal(value, b[i]));
  }
  return (
    isObject(a) &&
    isObject(b) &&
    [...keys(a, b)].every((key) => equal(get(a, key), get(b, key)))
  );
}

function mergeValue(base: unknown, mine: unknown, latest: unknown): MergeValue {
  if (equal(mine, latest) || equal(base, mine)) {
    return { value: latest, conflict: false };
  }
  return { value: mine, conflict: !equal(base, latest) };
}

function mergeObject(
  base: unknown,
  mine: unknown,
  latest: unknown,
  parameters = false
): MergeValue {
  const result = mergeValue(base, mine, latest);
  if (
    !result.conflict ||
    !isObject(mine) ||
    !isObject(latest) ||
    (base !== undefined && !isObject(base))
  ) {
    return result;
  }

  const original = base ?? {};
  const entries: [string, unknown][] = [];
  let conflict = false;
  for (const key of keys(original, mine, latest)) {
    // This array records independent toggle membership, not a user-defined sequence.
    if (
      parameters &&
      key === "enabledParameters" &&
      Array.isArray(mine[key]) &&
      Array.isArray(latest[key])
    ) {
      const was = new Set(Array.isArray(original[key]) ? original[key] : []);
      const enabled = new Set(latest[key]);
      for (const field of was)
        if (!mine[key].includes(field)) enabled.delete(field);
      for (const field of mine[key]) if (!was.has(field)) enabled.add(field);
      entries.push([key, [...enabled]]);
      continue;
    }
    const child = mergeObject(
      get(original, key),
      get(mine, key),
      get(latest, key)
    );
    if (child.value !== undefined) entries.push([key, child.value]);
    conflict ||= child.conflict;
  }
  return { value: Object.fromEntries(entries), conflict };
}

function indexEntries(list: unknown, key: string): Map<string, Fields> | null {
  if (!Array.isArray(list)) return null;
  const entries = new Map<string, Fields>();
  for (const item of list) {
    if (!isObject(item)) return null;
    const id = get(item, key);
    if (typeof id !== "string" || !id.trim() || entries.has(id)) return null;
    entries.set(id, item);
  }
  return entries;
}

function presetLinks(item: Fields | undefined, radioGroups: Set<unknown>) {
  const radio = item && radioGroups.has(item.groupId);
  return [
    item?.parentId ?? null,
    item?.childrenIds ?? [],
    item?.lastSelectedChildId,
    item?.groupId,
    item?.type ?? "message",
    // A radio selection can update several messages in one edit.
    radio ? item.isEnabled !== false : undefined,
    radio && isObject(item.metadata)
      ? item.metadata.lastEnabledState
      : undefined,
  ];
}

function changesLinks(
  original: Map<string, Fields>,
  next: Map<string, Fields>,
  field: string,
  radioGroups: Set<unknown>
) {
  for (const id of new Set([...original.keys(), ...next.keys()])) {
    const before = original.get(id);
    const after = next.get(id);
    if (
      field === "presetMessages" &&
      !equal(presetLinks(before, radioGroups), presetLinks(after, radioGroups))
    ) {
      return true;
    }
    if (field === "assets" && before && after && before.group !== after.group) {
      return true;
    }
  }
  return false;
}

function mergeList(
  field: string,
  base: unknown,
  mine: unknown,
  latest: unknown,
  presetGroups: unknown
): MergeValue | undefined {
  const identity = field === "assets" ? "entryId" : "id";
  const original = indexEntries(base === undefined ? [] : base, identity);
  const local = indexEntries(mine, identity);
  const remote = indexEntries(latest, identity);
  const radioGroups = new Set<unknown>();
  if (field === "presetMessages" && Array.isArray(presetGroups)) {
    for (const group of presetGroups) {
      if (isObject(group) && group.selectionMode === "radio")
        radioGroups.add(group.id);
    }
  }
  if (
    !original ||
    !local ||
    !remote ||
    changesLinks(original, local, field, radioGroups) ||
    changesLinks(original, remote, field, radioGroups)
  ) {
    return;
  }

  const baseIds = [...original.keys()];
  const mineIds = [...local.keys()];
  const latestIds = [...remote.keys()];
  const mineAdded = mineIds.filter((id) => !original.has(id));
  const latestAdded = latestIds.filter((id) => !original.has(id));
  const reordered = (
    ids: string[],
    side: Map<string, Fields>,
    added: string[]
  ) => !equal(ids, [...baseIds.filter((id) => side.has(id)), ...added]);
  const mineReordered = reordered(mineIds, local, mineAdded);
  const latestReordered = reordered(latestIds, remote, latestAdded);
  if (
    (mineReordered && !equal(baseIds, latestIds)) ||
    (latestReordered && !equal(baseIds, mineIds))
  ) {
    return;
  }

  // Use the one explicit order, or retain base order and append latest additions first.
  const order = mineReordered
    ? mineIds
    : latestReordered
      ? latestIds
      : [...baseIds, ...latestAdded, ...mineAdded];
  const entries = new Map<string, unknown>();
  let conflict = false;
  for (const id of new Set([...baseIds, ...latestAdded, ...mineAdded])) {
    // Token estimates can arrive while the edited body of that same message is saving.
    const merge =
      field === "presetMessages" && original.has(id) ? mergeObject : mergeValue;
    const item = merge(original.get(id), local.get(id), remote.get(id));
    if (item.value !== undefined) entries.set(id, item.value);
    conflict ||= item.conflict;
  }
  const value = [...new Set(order)]
    .filter((id) => entries.has(id))
    .map((id) => entries.get(id));
  // A delete/edit conflict can restore an entry missing from the explicit order.
  if (value.length !== entries.size) return;
  return { value, conflict };
}

/** Return changed JSON fields, including the companions needed for an atomic write. */
export function changedAgentFields(base: object, draft: object): string[] {
  const original = base as Fields;
  const mine = draft as Fields;
  const changed = new Set<string>();
  for (const key of keys(original, mine)) {
    if (metadata.has(key) || equal(get(original, key), get(mine, key)))
      continue;
    for (const field of linked.find((fields) => fields.includes(key)) ?? [
      key,
    ]) {
      changed.add(field);
    }
  }
  return [...changed];
}

/** Three-way merge of JSON Agent snapshots. Keep ordered, linked groups together when needed. */
export function mergeAgentConfig<T extends object>(
  base: T,
  draft: T,
  latest: T
) {
  const original = base as Fields;
  const mine = draft as Fields;
  const remote = latest as Fields;
  const merged = new Map(Object.entries(remote));
  const differences: {
    key: string;
    mine: unknown;
    latest: unknown;
    conflict: boolean;
    local: boolean;
  }[] = [];
  const remaining = keys(original, mine, remote);
  for (const key of remaining) {
    if (metadata.has(key)) continue;
    const group = linked.find((fields) => fields.includes(key)) ?? [key];
    const changed = (field: string, side: Fields) =>
      !equal(get(original, field), get(side, field));
    const local = group.some((field) => changed(field, mine));
    const other = group.some((field) => changed(field, remote));
    const first = group[0];
    let fine: MergeValue | undefined;
    if (first === "parameters" || first === "toolCallConfig") {
      fine = mergeObject(
        get(original, first),
        get(mine, first),
        get(remote, first),
        first === "parameters"
      );
    } else if (
      (first === "assets" || first === "presetMessages") &&
      local &&
      other &&
      group
        .slice(1)
        .every((field) => !changed(field, mine) && !changed(field, remote))
    ) {
      fine = mergeList(
        first,
        get(original, first),
        get(mine, first),
        get(remote, first),
        get(original, "presetGroups")
      );
    }
    for (const field of group) {
      remaining.delete(field);
      const draftValue = get(mine, field);
      const latestValue = get(remote, field);
      if (equal(draftValue, latestValue)) continue;
      const value = fine ? fine.value : local ? draftValue : latestValue;
      if (value === undefined) merged.delete(field);
      else merged.set(field, value);
      differences.push({
        key: field,
        mine: draftValue,
        latest: latestValue,
        conflict: fine?.conflict ?? (local && other),
        local,
      });
    }
  }
  return {
    merged: Object.fromEntries(merged) as T,
    differences,
    overlaps: differences.some((row) => row.conflict),
  };
}
