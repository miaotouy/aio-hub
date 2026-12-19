// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "@/shared/chat/content";
import { resolveMessageDisplayStatus } from "@/shared/chat/message-status";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";
import { scanVcpToolRequests } from "@/shared/tool-calling/vcp-request-scan";
import { projectMessageMedia } from "@/shared/chat/media-presentation";
import { countToolNames, formatToolSummary } from "@/shared/chat/tool-summary";
import { transformContent } from "@/shared/content-transform";
import type {
  MessagePresentationGroup,
  MessagePresentationRow,
  projectMessagePresentation,
} from "./messagePresentation";

type Presentation = ReturnType<typeof projectMessagePresentation>;
export interface MessageProcessSlot {
  id: string;
  kind: "message" | "process" | "turn";
  message: ChatMessageNode;
  members: ChatMessageNode[];
  groupId: string;
  title?: string;
  expanded?: boolean;
  /** Keep the current viewport following and its stop action mounted. */
  active?: boolean;
  /** Only a header standing in for a hidden or not-yet-created step spins. */
  spinning?: boolean;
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

interface ProcessContent {
  text: string;
  body: string;
  toolNames: string[];
  substantive?: boolean;
  streaming: boolean;
}
const processContentCache = new WeakMap<ChatMessageNode, ProcessContent>();
/** Share the renderer's request boundaries, including code and escaped values. */
function processContent(node: ChatMessageNode) {
  const text = getMessageText(node);
  const cached = processContentCache.get(node);
  const streaming = node.status === "generating";
  if (cached?.text === text && cached.streaming === streaming) return cached;
  const content: ProcessContent = {
    text,
    body: text,
    toolNames: [],
    streaming,
  };
  if (text.includes("<<<[TOOL_REQUEST]>>>")) {
    let cursor = 0;
    const body: string[] = [];
    for (const block of scanVcpToolRequests(text)) {
      // Only an in-flight request can borrow an open boundary for display.
      if (block.closed ? !block.toolName : !streaming) continue;
      body.push(text.slice(cursor, block.start));
      cursor = block.end;
      content.toolNames.push(block.toolName || "工具调用");
    }
    body.push(text.slice(cursor));
    content.body = body.join("");
  }
  // While a request opener is arriving (also between two requests), the
  // remaining prefix is not yet evidence of a prose reply. Keep source intact.
  const pending = streaming ? content.body.trimStart() : "";
  if (pending && "<<<[TOOL_REQUEST]>>>".startsWith(pending)) content.body = "";
  processContentCache.set(node, content);
  return content;
}

function toolCalls(node: ChatMessageNode) {
  return (
    node.metadata?.toolCalls ??
    (node.metadata?.toolCall ? [node.metadata.toolCall] : [])
  );
}
/** Estimate reading content using the renderer's visible text, including HTML. */
function hasSubstantiveBody(node: ChatMessageNode) {
  if (node.role !== "assistant") return false;
  const content = processContent(node);
  if (content.substantive !== undefined) return content.substantive;
  const length = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "").length;
  // Short commentary needs no parse. Requests have already been removed above.
  if (length(content.body) < 160) return (content.substantive = false);
  const text = transformContent(content.body, {
    format: "text",
    purpose: "summary",
    includeReasoning: false,
  });
  const size = length(text);
  // Preserve long prose, or a shorter explanation with multiple substantial
  // paragraphs/list items/code lines. Markup, URLs and hidden styles add no weight.
  return (content.substantive =
    size >= 360 ||
    (size >= 160 &&
      text.split(/\n+/).filter((block) => length(block) >= 32).length >= 2));
}
/** Keep the complete existing card outside folding when it carries a deliverable. */
export function exposed(node: ChatMessageNode, foldToolFailures = false) {
  const m = node.metadata;
  return !!(
    node.isEnabled === false ||
    node.attachments?.length ||
    node.virtualAttachments?.length ||
    hasSubstantiveBody(node) ||
    projectMessageMedia(node).hasDeliverable ||
    m?.partialImagePreviews?.length ||
    m?.error ||
    m?.emptyResponseDiagnostic ||
    m?.isCancelled ||
    m?.isTruncated ||
    m?.toolReplyRecovery ||
    ["error", "abnormal", "waiting"].includes(
      resolveMessageDisplayStatus(node) ?? ""
    ) ||
    toolCalls(node).some(
      (call) =>
        call.status === "awaiting_approval" ||
        !!call.resultMetadata?.externalAgentTask
    ) ||
    m?.toolCallsRequested?.some(
      (call) => call.status === "awaiting_approval"
    ) ||
    (!foldToolFailures &&
      [...toolCalls(node), ...(m?.toolCallsRequested ?? [])].some((call) =>
        ["error", "denied", "cancelled"].includes(call.status)
      ))
  );
}
export function silent(node: ChatMessageNode, foldToolFailures = false) {
  return (
    !exposed(node, foldToolFailures) &&
    (node.role === "tool" ||
      (node.role === "assistant" && !processContent(node).body.trim()))
  );
}
function toolStep(node: ChatMessageNode) {
  return (
    node.role === "tool" ||
    (node.role === "assistant" &&
      !!(
        node.metadata?.toolCallsRequested?.length ||
        node.metadata?.hostedVcpBatches?.length ||
        processContent(node).toolNames.length
      ))
  );
}

function toolLabel(name: string) {
  return name.split(/\s+\/\s+/).pop() || name;
}
function stepCounts(nodes: ChatMessageNode[]) {
  const counts = new Map<string, number>();
  const requests = new Map<string, number>();
  for (const node of nodes) {
    if (node.role === "assistant") {
      const requested = node.metadata?.toolCallsRequested;
      if (!requested?.length) {
        for (const name of processContent(node).toolNames)
          requests.set(name, (requests.get(name) ?? 0) + 1);
      } else if (nodes.length === 1) {
        return countToolNames(
          requested.map((call) => toolLabel(call.toolName))
        );
      }
    }
    if (node.role !== "tool") continue;
    const calls = toolCalls(node);
    if (!calls.length)
      counts.set("工具调用", (counts.get("工具调用") ?? 0) + 1);
    for (const call of calls) {
      const name = toolLabel(call.toolName);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  // Text requests and their result nodes describe the same calls.
  for (const [name, count] of requests)
    counts.set(name, Math.max(count, counts.get(name) ?? 0));
  return counts;
}
export function stepsTitle(nodes: ChatMessageNode[]) {
  const counts = stepCounts(nodes);
  return counts.size ? formatToolSummary(counts) : "思考过程";
}

/** A collapsed group reports only outstanding calls, not the batch history. */
function collapsedActivity(members: ChatMessageNode[]) {
  const executing: string[] = [];
  const queued: string[] = [];
  let generating = false;
  for (const node of members) {
    if (!liveNode(node)) continue;
    if (node.status === "generating") generating = true;
    if (node.role !== "tool") continue;
    for (const call of toolCalls(node)) {
      if (call.status === "executing") executing.push(toolLabel(call.toolName));
      if (call.status === "pending") queued.push(toolLabel(call.toolName));
    }
  }
  if (executing.length)
    return {
      title: `执行中 · ${formatToolSummary(countToolNames(executing))}`,
      spinning: true,
    };
  if (queued.length)
    return {
      title: `排队中 · ${formatToolSummary(countToolNames(queued))}`,
      spinning: false,
    };
  return generating
    ? { title: "处理中", spinning: true }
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
  openDetails?: ReadonlySet<string>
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
  function steps(
    nodes: ChatMessageNode[],
    groupId: string,
    {
      activeTail,
      focus = activeTail,
      betweenSteps = false,
      foldToolFailures = false,
    }: {
      activeTail?: ChatMessageNode;
      focus?: ChatMessageNode;
      betweenSteps?: boolean;
      foldToolFailures?: boolean;
    } = {}
  ) {
    const result: MessageProcessSlot[] = [];
    const isSilent = (node: ChatMessageNode) => silent(node, foldToolFailures);
    for (let i = 0; i < nodes.length;) {
      const start = i++;
      if (isSilent(nodes[start]))
        while (i < nodes.length && isSilent(nodes[i])) i++;
      const members = nodes.slice(start, i);
      if (
        !isSilent(members[0]) ||
        (members.length === 1 && !toolStep(members[0]))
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
            last === focus ||
            (!!activeTail && !autoCollapseTurnProcess));
        const activity = !expanded && live ? collapsedActivity(members) : null;
        const pendingNext = betweenSteps && last === activeTail;
        const title = activity?.title ?? stepsTitle(members);
        result.push({
          id,
          kind: "process",
          message: members[0],
          members,
          groupId,
          title: pendingNext ? `处理中 · ${title}` : title,
          spinning: activity?.spinning ?? pendingNext,
          active: live || last === activeTail,
          bounded: true,
          expanded,
        });
      }
    }
    return result;
  }
  function turn(nodes: ChatMessageNode[], groupId: string, chain?: RunChain) {
    if (!chain) return steps(nodes, groupId);
    const latest = chain.runs[chain.runs.length - 1];
    const live = nodes.some(liveNode);
    const tail = nodes[nodes.length - 1];
    // User interventions and actor changes can split one run into several fragments.
    const runTail = latest.nodeIds[latest.nodeIds.length - 1];
    // The owner announces the next ID before the window loads its session
    // revision. Only the visible path tip can bridge this gap, never a split
    // fragment above a user intervention or another actor.
    const atRunTail =
      runTail === tail.id ||
      (activeRun(latest) &&
        tail === visibleTail &&
        !path.has(runTail) &&
        latest.nodeIds.includes(tail.id));
    const active = live || (atRunTail && activeRun(latest));
    const activeTail = active ? tail : undefined;
    const final =
      tail?.role === "assistant" &&
      !!processContent(tail).body.trim() &&
      !toolStep(tail)
        ? tail
        : undefined;
    // A failed/stopped run keeps its terminal node and retry controls visible.
    const terminal =
      atRunTail && !active && latest.status !== "completed" ? tail : undefined;
    const process = nodes.filter(
      (node) =>
        node !== final &&
        node !== terminal &&
        !exposed(node, node !== tail || active)
    );
    if (nodes.length < 2 || !process.length || !nodes.some(toolStep))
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
      // A waiting placeholder keeps its stop action outside the preceding group.
      const preparing =
        tail.role === "assistant" &&
        tail.status === "waiting" &&
        !final &&
        !toolStep(tail);
      return steps(nodes, groupId, {
        activeTail,
        focus: preparing ? nodes[nodes.length - 2] : activeTail,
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
    const activity = !expanded && liveSteps ? collapsedActivity(process) : null;
    const entry: MessageProcessSlot = {
      id,
      kind: separate ? "turn" : "process",
      groupId,
      message: process[0],
      members: process,
      active: liveSteps || nodes[last] === activeTail,
      spinning: activity?.spinning ?? betweenSteps,
      bounded: !separate,
      title:
        activity?.title ??
        (active
          ? activeTurnTitle(process, betweenSteps)
          : chain.ids.size === nodes.length
            ? elapsedTitle(chain.runs)
            : stepsTitle(process)),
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
  for (const group of source.groups) {
    const projected: MessageProcessSlot[] = [];
    if (!enabled || group.actor.role !== "assistant") {
      projected.push(
        ...group.members.map((node) => messageSlot(node, group.id))
      );
    } else {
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
    const physical = { ...group, slotIds: projected.map((slot) => slot.id) };
    groups.push(physical);
    for (const [i, slot] of projected.entries()) {
      const row: MessagePresentationRow = {
        index: slots.length,
        groupId: group.id,
        first: i === 0,
        last: i === projected.length - 1,
        grouped: source.rows.get(slot.message.id)!.grouped,
        layoutKey: JSON.stringify([
          source.rows.get(slot.message.id)?.layoutKey,
          slot.kind,
          slot.expanded,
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
