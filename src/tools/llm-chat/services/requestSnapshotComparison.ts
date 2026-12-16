import {
  changedMacroNames,
  snapshotLeaves,
  sourceIdentity,
} from "../../../shared/chat/snapshotSourceChanges";
import {
  compareInputShape,
  type TrajectoryAnchor,
} from "../../../shared/chat/contextTrajectory";
import { vcpPlaceholders } from "../../../shared/chat/vcp-placeholders";
import type { TokenUsage } from "@aiohub/llm-core";
import type { ChatSessionDetail } from "../../../shared/chat/session";
import type {
  ChatRequestAttemptSnapshot,
  SnapshotContentPart,
  SnapshotMessageItem,
} from "../../../shared/chat/types/requestSnapshot";

export function snapshotVcpPlaceholders(snapshot: ChatRequestAttemptSnapshot) {
  const legacyVcp = snapshot.route.providerType === "vcp";
  return [
    ...(snapshot.topLevelSystem
      ? [{ index: -1, message: snapshot.topLevelSystem }]
      : []),
    ...snapshot.messages.map((message, index) => ({ index, message })),
  ].flatMap(({ index, message }) => {
    const placeholders = [
      ...new Set(
        message.parts.flatMap(
          (part) =>
            part.vcpPlaceholders ??
            (legacyVcp && part.kind === "text"
              ? vcpPlaceholders(part.textPreview ?? "")
              : [])
        )
      ),
    ];
    return placeholders.length ? [{ index, placeholders }] : [];
  });
}

type SelectableAttempt = TrajectoryAnchor &
  Pick<ChatRequestAttemptSnapshot, "triggerNodeId" | "status">;
export function defaultSnapshot<T extends SelectableAttempt>(
  attempts: T[],
  nodeId: string | null
) {
  const matching = attempts.filter(
    (attempt) =>
      nodeId &&
      (attempt.assistantNodeIds.includes(nodeId) ||
        attempt.triggerNodeId === nodeId)
  );
  return (
    [...matching].reverse().find((attempt) => attempt.status === "completed") ??
    matching[matching.length - 1]
  );
}
export function ancestorNodeIds(
  detail: ChatSessionDetail | null,
  nodeId: string | null
): Set<string> {
  const ancestors = new Set<string>();
  let current = nodeId ? detail?.nodes[nodeId] : undefined;
  while (current && !ancestors.has(current.id)) {
    ancestors.add(current.id);
    current = current.parentId ? detail?.nodes[current.parentId] : undefined;
  }
  return ancestors;
}
export function defaultSnapshotBaseline<T extends SelectableAttempt>(
  attempts: T[],
  selected: T,
  detail: ChatSessionDetail | null
) {
  const ancestors = ancestorNodeIds(
    detail,
    selected.triggerNodeId ?? selected.assistantNodeIds[0] ?? null
  );
  return [...attempts]
    .reverse()
    .find(
      (attempt) =>
        attempt.attemptId !== selected.attemptId &&
        attempt.startedAt <= selected.startedAt &&
        attempt.requestId !== selected.requestId &&
        attempt.assistantNodeIds.some((id) => ancestors.has(id))
    );
}
export interface ReasoningRemovalMatch {
  index: number;
  reason: keyof NonNullable<ChatRequestAttemptSnapshot["reasoningRemovals"]>;
  status: "repeated" | "onlyCurrent" | "unknown";
}

function removalTotal(snapshot: ChatRequestAttemptSnapshot) {
  if (!snapshot.reasoningRemovals && !snapshot.reasoningRemovalItems) return;
  return Object.values(snapshot.reasoningRemovals ?? {}).reduce(
    (sum, n) => sum + n,
    0
  );
}

/** A missing ID can hide a match. Only a complete baseline can prove absence. */
export function compareReasoningRemovals(
  current: ChatRequestAttemptSnapshot,
  baseline?: ChatRequestAttemptSnapshot | null
) {
  const total = removalTotal(current);
  const previous = baseline ? removalTotal(baseline) : undefined;
  if (total === undefined || (!total && !previous)) return;
  const previousIds = new Set(
    baseline?.reasoningRemovalItems?.map((item) => item.idHash)
  );
  const positions = new Map<string, number>();
  current.messages.forEach(({ reasoningIdHash: hash }, index) => {
    // A duplicated input ID cannot identify a unique message position.
    if (hash) positions.set(hash, positions.has(hash) ? -1 : index);
  });
  const seen = new Set<string>();
  let repeated = 0,
    onlyCurrent = 0;
  const matches: ReasoningRemovalMatch[] = [];
  for (const { idHash, reason } of current.reasoningRemovalItems ?? []) {
    if (!idHash || seen.has(idHash)) continue;
    seen.add(idHash);
    const status = previousIds.has(idHash)
      ? "repeated"
      : previousIds.size === previous
        ? "onlyCurrent"
        : "unknown";
    if (status === "repeated") repeated++;
    if (status === "onlyCurrent") onlyCurrent++;
    const index = positions.get(idHash);
    if (index !== undefined && index >= 0)
      matches.push({ index, reason, status });
  }
  matches.sort((a, b) => a.index - b.index);
  return {
    total,
    previous,
    repeated,
    onlyCurrent,
    unknown: total - repeated - onlyCurrent,
    matches,
  };
}

export function usageReadRatio(
  usage: TokenUsage | undefined
): number | undefined {
  if (
    !usage ||
    usage.isLocalEstimated ||
    !Object.keys(usage.reportedUsageFields ?? {}).some((key) =>
      /^(input_tokens|prompt_tokens|promptTokenCount)$/.test(key)
    ) ||
    usage.promptTokens <= 0 ||
    usage.promptTokensDetails?.cachedTokens === undefined
  )
    return undefined;
  return usage.promptTokensDetails.cachedTokens / usage.promptTokens;
}
export function compareSnapshotParts(
  before: SnapshotContentPart[],
  after: SnapshotContentPart[]
) {
  let firstPart = 0;
  while (
    firstPart < Math.min(before.length, after.length) &&
    before[firstPart].contentHash === after[firstPart].contentHash
  )
    firstPart++;
  const left = before[firstPart];
  const right = after[firstPart];
  let commonCharacters = 0;
  let prefixQuality: "exact" | "lowerBound" | "unavailable" = "unavailable";
  if (
    left?.textPreview !== undefined &&
    right?.textPreview !== undefined &&
    left.textState !== "redacted" &&
    right.textState !== "redacted"
  ) {
    const length = Math.min(left.textPreview.length, right.textPreview.length);
    while (
      commonCharacters < length &&
      left.textPreview[commonCharacters] === right.textPreview[commonCharacters]
    )
      commonCharacters++;
    // Avoid counting half a Unicode surrogate pair as a character.
    if (
      commonCharacters > 0 &&
      /[\uD800-\uDBFF]/.test(left.textPreview[commonCharacters - 1])
    )
      commonCharacters--;
    prefixQuality =
      left.textState === "full" && right.textState === "full"
        ? "exact"
        : "lowerBound";
  }
  return { firstPart, left, right, commonCharacters, prefixQuality };
}
export function compareRequestSnapshots(
  before: ChatRequestAttemptSnapshot,
  after: ChatRequestAttemptSnapshot
) {
  const {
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
  } = compareInputShape(before, after);
  const left: SnapshotMessageItem | undefined = before.messages[firstDiffIndex];
  const right: SnapshotMessageItem | undefined = after.messages[firstDiffIndex];
  const partDiff = compareTop
    ? compareSnapshotParts(
        before.topLevelSystem?.parts ?? [],
        after.topLevelSystem?.parts ?? []
      )
    : compareSnapshotParts(left?.parts ?? [], right?.parts ?? []);
  const causes: string[] = movedInstructions.map(
    ({ source, index }) =>
      `${source.sourceName ? `「${source.sourceName}」` : "指令内容"}从本轮指令移到第 ${index + 1} 条消息，正文一致`
  );
  const oldSources = new Map(
    before.sources.map((source) => [sourceIdentity(source), source])
  );
  const newSources = new Map(
    after.sources.map((source) => [sourceIdentity(source), source])
  );
  for (const source of after.sources) {
    const old = oldSources.get(sourceIdentity(source));
    if (source === macroChange?.source || source.sourceType === "merged")
      continue;
    const changed = old ? changedMacroNames(old, source) : [];
    const label = source.sourceName ? `「${source.sourceName}」` : "";
    if (changed.length && old?.contentHash !== source.contentHash)
      causes.push(`${label}宏变化：${changed.join("、")}`);
    else if (
      (source.vcpExpanded || old?.vcpExpanded) &&
      old?.contentHash !== source.contentHash
    )
      causes.push(`${label || "VCP 消息"}内容变化`);
    if (
      old &&
      source.sourceType === "session_history" &&
      old.contentHash !== source.contentHash
    )
      causes.push("历史来源内容变化");
    if (
      ["recall", "worldbook"].includes(source.sourceType ?? "") &&
      (!old || old.contentHash !== source.contentHash)
    )
      causes.push(
        `${source.sourceType === "recall" ? "Recall" : "世界书"}注入内容变化`
      );
  }
  const removed = before.sources.filter(
    (source) =>
      source.sourceType === "session_history" &&
      !newSources.has(sourceIdentity(source))
  );
  if (removed.length)
    causes.push(`先前输入中的 ${removed.length} 条历史来源已移出当前输入`);
  const beforeLeaves = snapshotLeaves(before),
    afterLeaves = snapshotLeaves(after);
  const oldLeaves = beforeLeaves(left?.sourceKeys ?? []);
  const newLeaves = afterLeaves(right?.sourceKeys ?? []);
  if (
    left &&
    right &&
    newLeaves.length > oldLeaves.length &&
    oldLeaves.length > 0 &&
    oldLeaves.every(
      (source, index) =>
        sourceIdentity(source) === sourceIdentity(newLeaves[index]) &&
        source.contentHash === newLeaves[index].contentHash
    )
  )
    causes.push("消息合并扩展了末条内容");
  const positionMap = new Map<string, number>();
  before.messages.forEach((message, index) =>
    beforeLeaves(message.sourceKeys).forEach((source) =>
      positionMap.set(sourceIdentity(source), index)
    )
  );
  const moved = after.messages.some((message, index) =>
    afterLeaves(message.sourceKeys).some((source) => {
      const key = sourceIdentity(source);
      return (
        oldSources.get(key)?.contentHash === source.contentHash &&
        positionMap.has(key) &&
        positionMap.get(key) !== index
      );
    })
  );
  if (moved) causes.push("正文稳定的来源在消息列表中发生位置移动");
  const relatedKeys = compareTop
    ? (after.topLevelSystem?.sourceKeys ?? [])
    : (right?.sourceKeys ?? []);
  if (kind !== "equal" && !relatedKeys.length && !summaryOnly && !boundaryEqual)
    causes.push("变化片段的来源待确认");
  return {
    kind,
    firstDiffIndex,
    boundaryEqual,
    configurationChanges,
    systemChanged,
    turnInstructionsChanged,
    toolsChanged,
    optionsChanged,
    partDiff,
    causes: [...new Set(causes)],
    summaryOnly,
    macroChange,
    movedInstructions,
    sources: afterLeaves(relatedKeys),
  };
}
