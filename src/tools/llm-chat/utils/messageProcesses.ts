// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  exposed,
  processContent,
  silent,
  stepCounts,
  stepsTitle,
  toolCalls,
  toolLabel,
  toolStep,
} from "@/shared/chat/message-steps";
export { exposed, silent, stepsTitle } from "@/shared/chat/message-steps";
import { resolveDailyNoteDisplay } from "@/tools/rich-text-renderer/utils/vcpDailyNote";
import { hostedToolProps } from "./planMessageRegions";
import { hasNativeRecord } from "./nativeRecords";
import { hasDispatch } from "@/tools/sub-agent/components/taskDispatch";
import { resolveMessageDisplayStatus } from "@/shared/chat/message-status";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";
import { countToolNames, formatToolSummary } from "@/shared/chat/tool-summary";
import { toolActivityHeading } from "./toolActivityHeading";
import type {
  MessagePresentationGroup,
  MessagePresentationRow,
  projectMessagePresentation,
} from "./messagePresentation";

type Presentation = ReturnType<typeof projectMessagePresentation>;
export interface MessageProcessSlot {
  id: string;
  kind: "message" | "process" | "turn" | "records";
  message: ChatMessageNode;
  members: ChatMessageNode[];
  groupId: string;
  title?: string;
  expanded?: boolean;
  /** Keep the current viewport following and its stop action mounted. */
  active?: boolean;
  /** Only a header standing in for a hidden or not-yet-created step spins. */
  spinning?: boolean;
  runningCalls?: ReturnType<typeof toolCalls>;
  /** A merged L2/L3 entry has the same bounded scrolling as a step group. */
  bounded?: boolean;
}
interface RunChain {
  runs: ChatGenerationSnapshot[];
  ids: Set<string>;
}
const activeRun = (run: ChatGenerationSnapshot) =>
  ["queued", "running", "waitingApproval"].includes(run.status);
const liveNode = (node: ChatMessageNode) =>
  ["generating", "waiting", "queued"].includes(
    resolveMessageDisplayStatus(node) ?? ""
  );

/** A collapsed group reports only outstanding calls, not the batch history. */
function collapsedActivity(members: ChatMessageNode[], heading?: string) {
  const executing: ReturnType<typeof toolCalls> = [];
  const queued: string[] = [];
  let generating = false;
  for (const node of members) {
    if (!liveNode(node)) continue;
    if (node.status === "generating" || node.status === "waiting")
      generating = true;
    if (node.role !== "tool") continue;
    for (const call of toolCalls(node)) {
      if (call.status === "executing") executing.push(call);
      if (call.status === "pending") queued.push(toolLabel(call.toolName));
    }
  }
  if (executing.length) {
    const names = executing.map((call) => toolLabel(call.toolName));
    return {
      title: `执行中 · ${heading ?? formatToolSummary(countToolNames(names))}`,
      runningCalls: executing,
      spinning: true,
    };
  }
  if (queued.length)
    return {
      title: `排队中 · ${heading ?? formatToolSummary(countToolNames(queued))}`,
      spinning: false,
    };
  return generating
    ? { title: heading ? `处理中 · ${heading}` : "处理中", spinning: true }
    : { title: "排队中", spinning: false };
}
function activeTurnTitle(nodes: ChatMessageNode[], betweenSteps: boolean) {
  const count = stepCounts(nodes).size;
  const summary = betweenSteps ? "处理中" : "本轮过程";
  return count ? `${summary} · ${count} 类工具` : summary;
}
function elapsedTitle(runs: ChatGenerationSnapshot[]) {
  // Continuations can happen hours apart. Sum the union of execution intervals.
  let elapsed = 0,
    end = 0;
  for (const run of runs) {
    const start = Math.max(end, run.acceptedAt);
    elapsed += Math.max(0, run.updatedAt - start);
    end = Math.max(end, run.updatedAt);
  }
  if (!Number.isFinite(elapsed) || elapsed <= 0) return "本轮过程";
  const seconds = Math.max(1, Math.round(elapsed / 1000));
  return `用时 ${seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`}`;
}

/** Merge overlapping continuation/reparse records using nodes on the selected path. */
function runChains(runs: ChatGenerationSnapshot[], path: Set<string>) {
  const owners = new Map<string, RunChain>();
  for (const run of [...runs].sort(
    (a, b) => a.acceptedAt - b.acceptedAt || a.id.localeCompare(b.id)
  )) {
    const ids = [...(run.preparationNodeIds ?? []), ...run.nodeIds].filter(
      (id) => path.has(id)
    );
    if (!ids.length) continue;
    const previous = new Set(
      ids.map((id) => owners.get(id)).filter((chain) => !!chain)
    );
    const chain: RunChain = { runs: [run], ids: new Set(ids) };
    for (const other of previous) {
      chain.runs.push(...other.runs);
      for (const id of other.ids) chain.ids.add(id);
    }
    chain.runs.sort(
      (a, b) => a.acceptedAt - b.acceptedAt || a.id.localeCompare(b.id)
    );
    for (const id of chain.ids) owners.set(id, chain);
  }
  return owners;
}

/** Native previews belong to the assistant until its tool receipt is published. */
export function toolDetailId(node: ChatMessageNode) {
  return node.role === "tool" &&
    node.metadata?.toolCallFormat === "native" &&
    node.parentId
    ? node.parentId
    : node.id;
}

/** Every returned slot is exactly one direct child of the message list/subgrid. */
export function projectMessageProcesses(
  source: Presentation,
  runs: ChatGenerationSnapshot[],
  choices: Pick<ReadonlyMap<string, boolean>, "get">,
  enabled: boolean,
  autoCollapseTurnProcess = true,
  openDetails?: ReadonlySet<string>,
  nativePreviews?: Pick<ReadonlySet<string>, "has">,
  recordPreviews?: Pick<ReadonlySet<string>, "has">
) {
  const slots: MessageProcessSlot[] = [];
  const rows = new Map<string, MessagePresentationRow>();
  const groups: MessagePresentationGroup[] = [];
  const path = new Set(source.rows.keys());
  const lastGroup = source.groups[source.groups.length - 1];
  const visibleTail = lastGroup?.members[lastGroup.members.length - 1];
  const reading = (node: ChatMessageNode) =>
    openDetails?.has(toolDetailId(node)) || openDetails?.has(`vcp:${node.id}`);
  const owners = enabled ? runChains(runs, path) : new Map<string, RunChain>();
  // The session can publish a live child before the run snapshot mentions it.
  // Bridge only the direct child of the running tip in this same identity group.
  const parent = lastGroup?.members.at(-2);
  if (
    enabled &&
    parent &&
    visibleTail &&
    !owners.has(visibleTail.id) &&
    liveNode(visibleTail)
  ) {
    const chain = owners.get(parent.id);
    const latest = chain?.runs.at(-1);
    if (
      chain &&
      latest?.status === "running" &&
      latest.nodeIds.at(-1) === parent.id
    )
      owners.set(visibleTail.id, chain);
  }
  const hasPreview = (node: ChatMessageNode) =>
    node.role === "assistant" && !!nativePreviews?.has(node.id);
  const isToolStep = (node: ChatMessageNode) =>
    toolStep(node) || hasPreview(node);
  // A receipt may be folded separately from a request containing commentary.
  const requests = new Map<string, ChatMessageNode>();
  function batchHeading(members: ChatMessageNode[], live: boolean) {
    let owner: string | undefined;
    for (const node of members) {
      if (!isToolStep(node)) continue;
      const id = node.role === "tool" ? node.parentId : node.id;
      if (!id || (!live && owner && owner !== id)) return;
      owner = id;
    }
    return owner ? toolActivityHeading(requests.get(owner)) : undefined;
  }
  function ownsTail(latest: ChatGenerationSnapshot, tail: ChatMessageNode) {
    // A snapshot can announce the next ID before its session revision arrives.
    // Only the visible tip can bridge that gap, never an earlier split fragment.
    const runTail = latest.nodeIds[latest.nodeIds.length - 1];
    return (
      runTail === tail.id ||
      (activeRun(latest) &&
        tail === visibleTail &&
        !path.has(runTail) &&
        latest.nodeIds.includes(tail.id))
    );
  }
  const messageSlot = (
    node: ChatMessageNode,
    groupId: string
  ): MessageProcessSlot => ({
    id: node.id,
    kind: "message",
    message: node,
    members: [node],
    groupId,
  });
  // Inline VCP and old diary fences live in the assistant's rich text. Keep
  // that reading surface outside the bounded step; the receipt folds separately.
  const inlineDiary = (node: ChatMessageNode) =>
    node.role === "assistant" && (processContent(node).inlineDiary ||
      node.metadata?.hostedVcpBatches?.some(batch =>
        batch.calls.some(call => resolveDailyNoteDisplay(hostedToolProps(call)))));
  function steps(
    nodes: ChatMessageNode[],
    groupId: string,
    {
      activeTail,
      betweenSteps = false,
      foldToolFailures = false,
    }: {
      activeTail?: ChatMessageNode;
      betweenSteps?: boolean;
      foldToolFailures?: boolean;
    } = {}
  ) {
    const result: MessageProcessSlot[] = [];
    // 子任务条目留在主聊天中，调用细节仍由工具消息自行折叠。
    const isSilent = (node: ChatMessageNode) =>
      !inlineDiary(node) &&
      !hasDispatch(node) &&
      silent(node, foldToolFailures, node === activeTail);
    for (let i = 0; i < nodes.length;) {
      const start = i++;
      if (isSilent(nodes[start]))
        while (i < nodes.length && isSilent(nodes[i])) i++;
      const members = nodes.slice(start, i);
      if (
        !isSilent(members[0]) ||
        (members.length === 1 && !isToolStep(members[0]))
      ) {
        result.push(messageSlot(members[0], groupId));
      } else {
        const id = `process:${members[0].id}`;
        const live = members.some(liveNode);
        const last = members[members.length - 1];
        const expanded =
          choices.get(id) ??
          (live ||
            members.some(reading) ||
            last === activeTail ||
            (!!activeTail && !autoCollapseTurnProcess));
        const heading = batchHeading(members, live);
        const activity =
          !expanded && live ? collapsedActivity(members, heading) : null;
        const pendingNext = betweenSteps && last === activeTail;
        const title =
          activity?.title ??
          heading ??
          (members.length === 1 && hasPreview(last) && !toolStep(last)
            ? "工具调用"
            : stepsTitle(members));
        result.push({
          id,
          kind: "process",
          message: members[0],
          members,
          groupId,
          title: pendingNext ? `处理中 · ${title}` : title,
          spinning: activity?.spinning ?? pendingNext,
          runningCalls: activity?.runningCalls,
          active: live || last === activeTail,
          bounded: true,
          expanded,
        });
      }
    }
    return result;
  }
  function turn(nodes: ChatMessageNode[], groupId: string, chain?: RunChain) {
    const tail = nodes[nodes.length - 1];
    if (!chain)
      return steps(nodes, groupId, {
        activeTail: liveNode(tail) ? tail : undefined,
      });
    const latest = chain.runs[chain.runs.length - 1];
    const live = nodes.some(liveNode);
    const atRunTail = ownsTail(latest, tail);
    const active = live || (atRunTail && activeRun(latest));
    const activeTail = active ? tail : undefined;
    const final =
      tail?.role === "assistant" &&
      !!processContent(tail).body.trim() &&
      !isToolStep(tail)
        ? tail
        : undefined;
    // A failed/stopped run keeps its terminal node and retry controls visible.
    const terminal =
      atRunTail && !active && latest.status !== "completed" ? tail : undefined;
    const process = nodes.filter(
      (node) =>
        node !== final &&
        node !== terminal &&
        !inlineDiary(node) &&
        !hasDispatch(node) &&
        !exposed(node, node !== tail || active, node === activeTail)
    );
    if (nodes.length < 2 || !process.length || !nodes.some(isToolStep))
      return steps(nodes, groupId, { activeTail });
    const processIds = new Set(process.map((node) => node.id));
    const outside = (node: ChatMessageNode) => !processIds.has(node.id);
    // An exposed card between silent steps also splits their scrollable groups.
    const first = nodes.indexOf(process[0]);
    const last = nodes.indexOf(process[process.length - 1]);
    const separate =
      process.some(
        (node) =>
          node.role === "assistant" && !!processContent(node).body.trim()
      ) || nodes.slice(first, last + 1).some(outside);
    // Only the last fragment of a split turn can own the gap between requests.
    const betweenSteps = !live && latest.status === "running" && atRunTail;
    if (active && separate) {
      // While prose separates the steps, only the individual groups can toggle.
      return steps(nodes, groupId, {
        activeTail,
        betweenSteps,
        foldToolFailures: true,
      });
    }
    const id = `turn:${chain.runs[0].id}:${latest.id}:${nodes[0].id}`;
    // A lone request may have been toggled before its first receipt arrived.
    const choice =
      choices.get(id) ??
      (active ? choices.get(`process:${process[0].id}`) : undefined);
    const expanded =
      choice ??
      (process.some(reading) || !autoCollapseTurnProcess || (active && !final));
    const liveSteps = live && process.some(liveNode);
    const heading =
      separate && expanded ? undefined : batchHeading(process, liveSteps);
    const activity =
      !expanded && liveSteps ? collapsedActivity(process, heading) : null;
    const turnTitle = () => {
      if (activity) return activity.title;
      if (active) {
        if (!heading) return activeTurnTitle(process, betweenSteps);
        return betweenSteps ? `处理中 · ${heading}` : heading;
      }
      if (chain.ids.size !== nodes.length) return heading ?? stepsTitle(process);
      const elapsed = elapsedTitle(chain.runs);
      return heading ? `${heading} · ${elapsed}` : elapsed;
    };
    const entry: MessageProcessSlot = {
      id,
      kind: separate ? "turn" : "process",
      groupId,
      message: process[0],
      members: process,
      active: liveSteps || nodes[last] === activeTail,
      spinning: activity?.spinning ?? betweenSteps,
      runningCalls: activity?.runningCalls,
      bounded: !separate,
      title: turnTitle(),
      expanded,
    };
    if (!separate) {
      // Keep deliverables and diagnostics in their original order around the entry.
      return nodes.flatMap((node) =>
        node === process[0]
          ? [entry]
          : outside(node)
            ? [messageSlot(node, groupId)]
            : []
      );
    }
    const result: MessageProcessSlot[] = [];
    for (let i = 0; i < nodes.length;) {
      const node = nodes[i];
      if (node === process[0]) result.push(entry);
      if (outside(node)) {
        result.push(messageSlot(node, groupId));
        i++;
      } else {
        const start = i++;
        while (i < nodes.length && !outside(nodes[i])) i++;
        if (entry.expanded)
          result.push(
            ...steps(nodes.slice(start, i), groupId, {
              foldToolFailures: true,
            })
          );
      }
    }
    return result;
  }
  for (const [groupIndex, group] of source.groups.entries()) {
    const projected: MessageProcessSlot[] = [];
    if (!enabled || group.actor.role !== "assistant") {
      projected.push(
        ...group.members.map((node) => messageSlot(node, group.id))
      );
    } else {
      for (const node of group.members)
        if (node.role === "assistant") requests.set(node.id, node);
      for (let i = 0; i < group.members.length;) {
        const start = i++,
          chain = owners.get(group.members[start].id);
        while (
          i < group.members.length &&
          owners.get(group.members[i].id) === chain
        )
          i++;
        projected.push(...turn(group.members.slice(start, i), group.id, chain));
      }
    }
    // Reading rows have a stable key across step/turn regrouping. The process
    // retains the source node address for search, selection and diagnostics.
    if (enabled && group.actor.role === "assistant") {
      const anchors = new Map<string, number>();
      projected.forEach((slot, i) => {
        for (const node of slot.members) anchors.set(node.id, i);
      });
      let after = 0,
        inserted = 0;
      for (const [i, node] of group.members.entries()) {
        // A closed turn can own a step after another exposed message.
        after = Math.max(after, anchors.get(node.id) ?? 0);
        if (node.role !== "assistant") continue;
        const next =
          group.members[i + 1] ?? source.groups[groupIndex + 1]?.actor;
        if (
          !recordPreviews?.has(node.id) &&
          !hasNativeRecord(
            node,
            next?.role === "tool" && next.parentId === node.id
              ? next
              : undefined
          )
        )
          continue;
        projected.splice(after + 1 + inserted++, 0, {
          id: `records:${node.id}`,
          kind: "records",
          groupId: group.id,
          message: node,
          members: [],
          active: liveNode(node),
        });
      }
    }
    const tail = group.members[group.members.length - 1];
    const latest = owners.get(tail.id)?.runs.at(-1);
    const loopActive =
      enabled &&
      (group.actor.role === "assistant" ||
        (group.actor.role === "tool" && !!latest)) &&
      !tail.metadata?.error &&
      !tail.metadata?.isCancelled &&
      tail.status !== "error" &&
      (!latest || activeRun(latest)) &&
      (group.activityNode?.status === "generating" ||
        group.activityNode?.status === "waiting" ||
        (!!latest && latest.status !== "queued" && ownsTail(latest, tail)));
    const physical = {
      ...group,
      loopActive,
      slotIds: projected.map((slot) => slot.id),
    };
    groups.push(physical);
    for (const [i, slot] of projected.entries()) {
      const row: MessagePresentationRow = {
        index: slots.length,
        groupId: group.id,
        first: i === 0,
        last: i === projected.length - 1,
        grouped:
          source.rows.get(slot.message.id)!.grouped || projected.length > 1,
        layoutKey: JSON.stringify([
          source.rows.get(slot.message.id)?.layoutKey,
          slot.kind,
          slot.expanded,
          i === projected.length - 1 && loopActive,
          slot.members.map((node) => [node.id, node.status]),
          i,
          projected.length,
        ]),
      };
      rows.set(slot.id, row);
      // Expanded turn headers own only hidden members; child slots overwrite these addresses.
      for (const node of slot.members) rows.set(node.id, row);
      slots.push(slot);
    }
  }
  return {
    ...source,
    slots,
    rows,
    groups,
    sourceRows: source.rows,
    groupById: new Map(groups.map((group) => [group.id, group])),
  };
}
