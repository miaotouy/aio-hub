// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ChatRequestAttemptSnapshot,
  SnapshotSource,
} from "./types/requestSnapshot";

export const sourceIdentity = (s: SnapshotSource) =>
  JSON.stringify([s.sourceType ?? "unknown", s.sourceId ?? null, s.occurrence]);

/** Source keys belong to one request. Resolve merges before comparing across requests. */
export function snapshotLeaves(snapshot: ChatRequestAttemptSnapshot) {
  const byKey = new Map(snapshot.sources.map((s) => [s.sourceKey, s]));
  return (keys: string[]) => {
    const visited = new Set<string>();
    const result: SnapshotSource[] = [];
    function visit(key: string) {
      if (visited.has(key)) return;
      visited.add(key);
      const source = byKey.get(key);
      if (!source) return;
      if (source.parentSourceKeys?.length)
        source.parentSourceKeys.forEach(visit);
      else result.push(source);
    }
    keys.forEach(visit);
    return result;
  };
}

export const isClockMacro = (name: string) =>
  /^(?:(?:date|time|datetime|weekday)(?:_\w+)?|time24|isotime|timestamp|shichen)$/i.test(
    name
  );

export function changedMacroNames(
  old: SnapshotSource,
  current: SnapshotSource
) {
  if (!old.executedMacros || !current.executedMacros) return [];
  const index = (source: SnapshotSource) =>
    new Map(
      source.executedMacros?.map((m) => [`${m.name}:${m.occurrence}`, m])
    );
  const left = index(old),
    right = index(current);
  const changed = new Set<string>();
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(key),
      b = right.get(key);
    if (a?.outputHash !== b?.outputHash) changed.add((b ?? a)!.name);
  }
  return [...changed];
}

/** Responses may move a stable instruction into the message list after tool use. */
export function movedTurnSources(
  before: ChatRequestAttemptSnapshot,
  after: ChatRequestAttemptSnapshot
) {
  if (!before.topLevelSystem?.afterInput) return [];
  const pending = new Map(
    snapshotLeaves(before)(before.topLevelSystem.sourceKeys)
      .filter((s) => s.sourceId != null)
      .map((s) => [sourceIdentity(s), s.contentHash])
  );
  const leaves = snapshotLeaves(after);
  return after.messages.flatMap((message, index) =>
    leaves(message.sourceKeys)
      .filter((s) => pending.get(sourceIdentity(s)) === s.contentHash)
      .map((source) => ({ source, index }))
  );
}

/** Match only the first changed contribution at the wire boundary. A later clock
 * can also tick when a tool exchange is inserted before it. */
export function firstMacroChange(
  before: ChatRequestAttemptSnapshot,
  after: ChatRequestAttemptSnapshot,
  index: number
) {
  const left = index === -1 ? before.topLevelSystem : before.messages[index];
  const right = index === -1 ? after.topLevelSystem : after.messages[index];
  if (!left || !right || left.wireHash === right.wireHash) return;
  if (
    index === -1
      ? before.topLevelSystem?.afterInput !== after.topLevelSystem?.afterInput
      : before.messages[index].role !== after.messages[index].role
  )
    return;
  const old = snapshotLeaves(before)(left.sourceKeys);
  const leaves = snapshotLeaves(after);
  const current = leaves(right.sourceKeys);
  for (const [i, source] of current.entries()) {
    const previous = old[i];
    if (!previous || sourceIdentity(previous) !== sourceIdentity(source))
      return;
    if (previous.contentHash === source.contentHash) continue;
    const names = changedMacroNames(previous, source);
    if (!names.length) return;
    const clock = names.find(
      (name) =>
        isClockMacro(name) &&
        previous.executedMacros?.some((m) => m.name === name) &&
        source.executedMacros?.some((m) => m.name === name)
    );
    const vcp = !!(source.vcpExpanded && previous.vcpExpanded);
    const comparable = !!(
      vcp &&
      clock &&
      source.withoutClockHash &&
      previous.withoutClockHash
    );
    const onlyClock =
      comparable && source.withoutClockHash === previous.withoutClockHash;
    const otherTextChanged = comparable && !onlyClock;
    const macro = source.executedMacros?.find((m) => m.name === clock);
    let duplicate: SnapshotSource | undefined;
    if (
      vcp &&
      macro &&
      index >= 0 &&
      source.executedMacros?.filter((m) => isClockMacro(m.name)).length === 1
    ) {
      const later = after.messages
        .slice(index + 1)
        .flatMap((m) => m.sourceKeys);
      if (after.topLevelSystem?.afterInput)
        later.push(...after.topLevelSystem.sourceKeys);
      duplicate = leaves(later).find(
        (other) =>
          !other.vcpExpanded &&
          other.sourceId !== source.sourceId &&
          ["agent_preset", "anchor_injection", "depth_injection"].includes(
            other.sourceType ?? ""
          ) &&
          other.executedMacros?.some(
            (m) =>
              m.name === clock &&
              m.argsHash === macro.argsHash &&
              m.outputHash === macro.outputHash
          )
      );
    }
    const location =
      index >= 0
        ? `第 ${index + 1} 条`
        : after.topLevelSystem?.afterInput
          ? "本轮指令"
          : "顶层指令";
    const label = source.sourceName
      ? `「${source.sourceName}」`
      : vcp
        ? "VCP 消息"
        : "";
    const detail = onlyClock
      ? "仅时间变化"
      : otherTextChanged
        ? "时间和正文均有变化"
        : `宏变化：${names.slice(0, 3).join("、")}${names.length > 3 ? "等" : ""}`;
    const summary = `${location}${label}${detail}`;
    return {
      index,
      source,
      names,
      clock,
      onlyClock,
      otherTextChanged,
      vcp,
      duplicate,
      summary,
    };
  }
}
