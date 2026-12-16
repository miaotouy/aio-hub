// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ChatRequestAttemptSnapshot,
  ContextTrajectoryEntry,
} from "./types/requestSnapshot";
import {
  firstMacroChange,
  movedTurnSources,
  sourceIdentity,
} from "./snapshotSourceChanges";
import type { ChatSessionDetail } from "./session";
export function compareInputShape(
  before: ChatRequestAttemptSnapshot,
  after: ChatRequestAttemptSnapshot
) {
  const configurationChanges: string[] = [];
  if (before.route.actualModelId !== after.route.actualModelId)
    configurationChanges.push("实际模型变化");
  if (before.route.actualProfileId !== after.route.actualProfileId)
    configurationChanges.push("渠道配置身份变化");
  if (
    before.route.adapterId !== after.route.adapterId ||
    before.route.providerType !== after.route.providerType
  )
    configurationChanges.push("请求协议变化");
  if (before.route.cacheScopeFingerprint !== after.route.cacheScopeFingerprint)
    configurationChanges.push("缓存范围配置变化");
  const toolsChanged =
    before.nativeToolsDigest?.schemaHash !==
    after.nativeToolsDigest?.schemaHash;
  const topHash = (
    snapshot: ChatRequestAttemptSnapshot,
    afterInput: boolean
  ) =>
    !!snapshot.topLevelSystem?.afterInput === afterInput
      ? snapshot.topLevelSystem?.wireHash
      : undefined;
  const systemChanged = topHash(before, false) !== topHash(after, false);
  const turnInstructionsChanged =
    topHash(before, true) !== topHash(after, true);
  const optionsChanged = before.promptOptionsHash !== after.promptOptionsHash;
  if (toolsChanged) configurationChanges.push("工具定义变化");
  if (optionsChanged) configurationChanges.push("输入配置变化");
  let firstDiffIndex = 0;
  while (
    firstDiffIndex < Math.min(before.messages.length, after.messages.length) &&
    before.messages[firstDiffIndex].role ===
      after.messages[firstDiffIndex].role &&
    before.messages[firstDiffIndex].wireHash ===
      after.messages[firstDiffIndex].wireHash
  )
    firstDiffIndex++;
  const boundaryEqual =
    firstDiffIndex === before.messages.length &&
    firstDiffIndex === after.messages.length;
  const leadingEqual =
    !toolsChanged &&
    !systemChanged &&
    !turnInstructionsChanged &&
    !optionsChanged &&
    configurationChanges.length === 0;
  const summaryOnly =
    before.captureQuality === "summaryOnly" ||
    after.captureQuality === "summaryOnly";
  const compareTop =
    systemChanged || (turnInstructionsChanged && boundaryEqual);
  const macroChange = summaryOnly
    ? undefined
    : firstMacroChange(before, after, compareTop ? -1 : firstDiffIndex);
  const movedInstructions =
    !summaryOnly && turnInstructionsChanged
      ? movedTurnSources(before, after)
      : [];
  const kind =
    before.inputHash === after.inputHash
      ? "equal"
      : summaryOnly
        ? "summary"
        : leadingEqual &&
            firstDiffIndex === before.messages.length &&
            after.messages.length > before.messages.length
          ? "append"
          : leadingEqual &&
              firstDiffIndex === after.messages.length &&
              before.messages.length > after.messages.length
            ? "shorten"
            : "changed";
  return {
    kind,
    compareTop,
    macroChange,
    movedInstructions,
    firstDiffIndex,
    boundaryEqual,
    configurationChanges,
    systemChanged,
    turnInstructionsChanged,
    toolsChanged,
    optionsChanged,
    summaryOnly,
  } as const;
}

export type TrajectoryAnchor = Pick<
  ChatRequestAttemptSnapshot,
  "attemptId" | "requestId" | "attemptIndex" | "assistantNodeIds" | "startedAt"
>;
export type SnapshotAttemptSummary = TrajectoryAnchor &
  Pick<
    ChatRequestAttemptSnapshot,
    "triggerNodeId" | "status" | "providerUsage"
  > & {
    model: string;
    messageCount: number;
  };

export function snapshotAttemptSummary(
  attempt: ChatRequestAttemptSnapshot
): SnapshotAttemptSummary {
  return {
    attemptId: attempt.attemptId,
    requestId: attempt.requestId,
    attemptIndex: attempt.attemptIndex,
    assistantNodeIds: attempt.assistantNodeIds,
    triggerNodeId: attempt.triggerNodeId,
    startedAt: attempt.startedAt,
    status: attempt.status,
    model: attempt.route.actualModelId,
    messageCount: attempt.messages.length,
    providerUsage: attempt.providerUsage,
  };
}

export function trajectoryBaseline<T extends TrajectoryAnchor>(
  records: T[],
  current: TrajectoryAnchor & { triggerNodeId?: string },
  nodes: ChatSessionDetail["nodes"]
): T | undefined {
  const eligible = records.filter(
    (r) => r.attemptId !== current.attemptId && r.startedAt <= current.startedAt
  );
  const newest = (rows: T[]) =>
    rows.reduce<T | undefined>(
      (best, r) =>
        !best ||
        r.startedAt > best.startedAt ||
        (r.startedAt === best.startedAt && r.attemptIndex > best.attemptIndex)
          ? r
          : best,
      undefined
    );
  const retry = newest(
    eligible.filter(
      (r) =>
        r.requestId === current.requestId &&
        r.attemptIndex < current.attemptIndex
    )
  );
  if (retry) return retry;
  const byNode = new Map<string, T>();
  for (const r of eligible)
    if (r.requestId !== current.requestId)
      for (const id of [r.requestId, ...r.assistantNodeIds]) {
        const prev = byNode.get(id);
        byNode.set(id, prev ? newest([prev, r])! : r);
      }
  const seen = new Set<string>();
  for (
    let id = current.triggerNodeId;
    id && !seen.has(id);
    id = nodes[id]?.parentId ?? undefined
  ) {
    const base = byNode.get(id);
    if (base) return base;
    seen.add(id);
  }
}

export function trajectorySummary(
  before: ChatRequestAttemptSnapshot,
  after: ChatRequestAttemptSnapshot
): string {
  const shape = compareInputShape(before, after);
  const notes = [...shape.configurationChanges];
  if (shape.summaryOnly)
    return [
      ...notes,
      before.inputHash === after.inputHash
        ? "输入相同"
        : "输入有变化，仅保留整体摘要",
    ].join(" · ");
  const focus = shape.macroChange;
  if (focus) notes.push(focus.summary);
  if (shape.movedInstructions.length) {
    const names = shape.movedInstructions
      .slice(0, 2)
      .map((m) => m.source.sourceName)
      .filter(Boolean)
      .join("、");
    notes.push(`${names || "本轮指令"}移入消息列表，正文一致`);
  } else if (shape.turnInstructionsChanged && focus?.index !== -1)
    notes.push("本轮指令变化");
  if (!focus && shape.systemChanged) notes.push("顶层指令变化");
  if (
    before.captureQuality === "complete" &&
    after.captureQuality === "complete"
  ) {
    const left = new Map(before.sources.map((s) => [sourceIdentity(s), s]));
    const right = new Set(after.sources.map(sourceIdentity));
    const removed = before.sources.filter(
      (s) => s.sourceType === "session_history" && !right.has(sourceIdentity(s))
    ).length;
    if (removed) notes.push(`移出 ${removed} 条历史消息`);
    if (
      after.sources.some(
        (s) =>
          s !== focus?.source &&
          (s.vcpExpanded || left.get(sourceIdentity(s))?.vcpExpanded) &&
          left.get(sourceIdentity(s))?.contentHash !== s.contentHash
      )
    )
      notes.push("VCP 消息内容变化");
    for (const [kind, label] of [
      ["recall", "记忆"],
      ["worldbook", "世界书"],
    ] as const) {
      const changes = after.sources.filter(
        (s) =>
          s.sourceType === kind &&
          left.get(sourceIdentity(s))?.contentHash !== s.contentHash
      );
      changes.push(
        ...before.sources.filter(
          (s) => s.sourceType === kind && !right.has(sourceIdentity(s))
        )
      );
      if (changes.length) {
        const names = [
          ...new Set(
            changes
              .map((s) => String(s.sourceName || s.sourceId || "").slice(0, 64))
              .filter(Boolean)
          ),
        ].slice(0, 2);
        notes.push(
          `${label}变化 ${changes.length} 处${names.length ? "：" + names.join("、") : ""}`
        );
      }
    }
  }
  if (shape.kind === "append")
    notes.push(`追加 ${after.messages.length - before.messages.length} 条消息`);
  else if (shape.kind === "shorten")
    notes.push(
      `末尾减少 ${before.messages.length - after.messages.length} 条消息`
    );
  else if (!shape.boundaryEqual && !notes.length) {
    const i = shape.firstDiffIndex;
    const role = after.messages[i]?.role;
    const first =
      role === "system" || role === "developer" ? "系统消息" : "消息";
    notes.push(`第 ${i + 1} 条${first}起有变化`);
  }
  return (
    notes.join(" · ") || (shape.kind === "equal" ? "输入相同" : "输入有变化")
  );
}

export function makeTrajectoryEntry(
  attempt: ChatRequestAttemptSnapshot,
  entries: ContextTrajectoryEntry[],
  recent: ChatRequestAttemptSnapshot[],
  nodes: ChatSessionDetail["nodes"],
  anchors: TrajectoryAnchor[] = recent
): ContextTrajectoryEntry {
  const prior = entries.find((e) => e.attemptId === attempt.attemptId);
  const known = new Map<string, TrajectoryAnchor>(
    anchors.map((r) => [r.attemptId, r])
  );
  for (const r of entries) known.set(r.attemptId, r);
  const baselineId = prior
    ? prior.baselineId
    : trajectoryBaseline([...known.values()], attempt, nodes)?.attemptId;
  const base = recent.find((r) => r.attemptId === baselineId);
  return {
    attemptId: attempt.attemptId,
    requestId: attempt.requestId,
    triggerNodeId: attempt.triggerNodeId,
    assistantNodeIds: attempt.assistantNodeIds.filter(
      (id) => id !== attempt.requestId
    ),
    attemptIndex: attempt.attemptIndex,
    startedAt: attempt.startedAt,
    model: attempt.route.actualModelId,
    status: attempt.status,
    ...(baselineId ? { baselineId } : {}),
    summary:
      prior?.summary ??
      (base
        ? trajectorySummary(base, attempt)
        : baselineId
          ? "对照请求仅剩摘要"
          : "无可对照的请求"),
  };
}
