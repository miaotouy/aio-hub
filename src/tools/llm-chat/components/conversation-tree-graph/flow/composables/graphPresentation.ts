// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { resolveMessageDisplayStatus } from "@/shared/chat/message-status";
import {
  boundary,
  projectMessagePresentation,
  type MessagePresentationGroup,
} from "../../../../utils/messagePresentation";
import { silent, stepsTitle } from "../../../../utils/messageProcesses";

export interface GraphProcessSlot {
  id: string;
  kind: "message" | "process";
  members: ChatMessageNode[];
  title?: string;
  expanded?: boolean;
  active?: boolean;
  failedToolCallCount?: number;
}

export interface GraphNodeGroup extends MessagePresentationGroup {
  headId: string;
  tailId: string;
  slots: GraphProcessSlot[];
}

/** A request can be present on both its assistant and tool-result nodes. */
export function graphToolFailureCount(members: ChatMessageNode[]) {
  const failed = new Set<string>();
  for (const member of members) {
    const metadata = member.metadata;
    const calls = [
      ...(metadata?.toolCallsRequested ?? []),
      ...(metadata?.toolCalls ??
        (metadata?.toolCall ? [metadata.toolCall] : [])),
    ];
    for (const call of calls)
      if (["error", "denied", "cancelled"].includes(call.status))
        failed.add(call.requestId);
  }
  return failed.size;
}

export function graphProcessSlots(
  members: ChatMessageNode[],
  choices: ReadonlyMap<string, boolean>
): GraphProcessSlot[] {
  const slots: GraphProcessSlot[] = [];
  let lastAssistantIndex = -1;
  members.forEach((member, index) => {
    if (member.role === "assistant") lastAssistantIndex = index;
  });
  // Once the assistant has continued, historical call failures belong to the
  // process. Approvals, deliverables and message-level diagnostics stay exposed.
  const isSilent = (index: number) =>
    silent(
      members[index],
      members[index].status === "complete" && index < lastAssistantIndex
    );
  for (let i = 0; i < members.length;) {
    const start = i++;
    if (isSilent(start)) while (i < members.length && isSilent(i)) i++;
    const steps = members.slice(start, i);
    if (steps.length < 2) {
      slots.push({ id: steps[0].id, kind: "message", members: steps });
      continue;
    }
    const id = `process:${steps[0].id}`;
    const active = steps.some(isGraphMemberLive);
    slots.push({
      id,
      kind: "process",
      members: steps,
      title: stepsTitle(steps),
      active,
      failedToolCallCount: graphToolFailureCount(steps),
      expanded: choices.get(id) ?? active,
    });
  }
  return slots;
}

export function isGraphMemberLive(member: ChatMessageNode) {
  return ["generating", "waiting", "queued"].includes(
    resolveMessageDisplayStatus(member) ?? ""
  );
}

export function refreshGraphGroup(
  group: MessagePresentationGroup,
  choices: ReadonlyMap<string, boolean>
): GraphNodeGroup {
  return {
    ...group,
    headId: group.members[0].id,
    tailId: group.members[group.members.length - 1].id,
    activityNode: [...group.members].reverse().find(isGraphMemberLive),
    slots: graphProcessSlots(group.members, choices),
  };
}

/** Trees are partitioned into single-child chains before applying shared identity rules. */
export function projectGraphPresentation(
  source: Record<string, ChatMessageNode>,
  rootId: string | null,
  owners: ReadonlyMap<string, string>,
  choices: ReadonlyMap<string, boolean> = new Map()
) {
  const children = new Map<string, ChatMessageNode[]>();
  for (const node of Object.values(source)) {
    if (!node.parentId || !source[node.parentId]) continue;
    const list = children.get(node.parentId) ?? [];
    list.push(node);
    children.set(node.parentId, list);
  }
  const visited = new Set<string>();
  const groups: GraphNodeGroup[] = [];
  const stack = Object.values(source).filter(
    (n) => !n.parentId || !source[n.parentId]
  );
  function walk(start: ChatMessageNode) {
    stack.push(start);
    while (stack.length) {
      let node = stack.pop()!;
      if (visited.has(node.id)) continue;
      const chain: ChatMessageNode[] = [];
      while (!visited.has(node.id)) {
        visited.add(node.id);
        chain.push(node);
        const next = children.get(node.id) ?? [];
        const child = next[0];
        if (
          next.length !== 1 ||
          node.id === rootId ||
          boundary(node) ||
          child.id === rootId ||
          boundary(child) ||
          owners.get(node.id) !== owners.get(child.id)
        ) {
          stack.push(...next);
          break;
        }
        node = child;
      }
      for (const group of projectMessagePresentation(chain, true).groups)
        groups.push(refreshGraphGroup(group, choices));
    }
  }
  while (stack.length) walk(stack.pop()!);
  for (const node of Object.values(source))
    if (!visited.has(node.id)) walk(node);
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const memberToGroupId = new Map<string, string>();
  for (const group of groups)
    for (const member of group.members)
      memberToGroupId.set(member.id, group.id);
  return { groups, groupById, memberToGroupId };
}

/** Only the affected identity group is inspected on a single-tail append. */
export function canAppendGraphMember(
  group: GraphNodeGroup,
  node: ChatMessageNode
) {
  return (
    projectMessagePresentation([...group.members, node], true).groups.length ===
    1
  );
}

export interface GraphTopologyNode {
  id: string;
  parentId: string | null;
}

export function graphTopology(
  nodes: readonly { id: string }[],
  edges: readonly { source: string; target: string }[]
): GraphTopologyNode[] {
  const parents = new Map(nodes.map((n) => [n.id, null as string | null]));
  for (const edge of edges)
    if (
      edge.source !== edge.target &&
      parents.has(edge.source) &&
      parents.has(edge.target)
    )
      parents.set(edge.target, edge.source);
  return nodes.map((n) => ({ id: n.id, parentId: parents.get(n.id)! }));
}

export function buildGraphNodeDepthMap(topology: GraphTopologyNode[]) {
  const children = new Map<string, string[]>();
  for (const node of topology) {
    if (!node.parentId) continue;
    const list = children.get(node.parentId) ?? [];
    list.push(node.id);
    children.set(node.parentId, list);
  }
  const depths = new Map<string, number>();
  const stack = topology
    .filter((n) => !n.parentId)
    .map((n) => ({ id: n.id, depth: 0 }));
  while (stack.length) {
    const node = stack.pop()!;
    if (depths.has(node.id)) continue;
    depths.set(node.id, node.depth);
    for (const id of children.get(node.id) ?? [])
      stack.push({ id, depth: node.depth + 1 });
  }
  return depths;
}
