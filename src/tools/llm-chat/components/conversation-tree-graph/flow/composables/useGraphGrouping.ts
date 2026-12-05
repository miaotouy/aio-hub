// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { markRaw, watch, type Ref } from "vue";
import type { ChatSessionDetail } from "@/shared/chat/session";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { actorKey, boundary } from "../../../../utils/messagePresentation";
import {
  buildGraphNodeDepthMap,
  canAppendGraphMember,
  graphTopology,
  projectGraphPresentation,
  refreshGraphGroup,
  type GraphNodeGroup,
} from "./graphPresentation";
import type { GraphRenderContext } from "./useFlowTreeGraph";
import { GRAPH_NODE_GROUP_WIDTH_MIN } from "./graphNodeMetrics";

/** Identity changes can split a chain; status/content changes only rebuild its slots. */
export function graphIdentitySignature(node: ChatMessageNode) {
  const m = node.metadata;
  return JSON.stringify([
    node.role,
    boundary(node),
    actorKey(node),
    m?.origin,
    m?.userProfileId,
    m?.vcpResponse?.requestId,
    m?.knowledgeReferenceRequestId,
    m?.toolCallsRequested?.map((c) => c.requestId),
    m?.toolCall?.requestId,
    m?.toolCalls?.map((c) => c.requestId),
  ]);
}

interface GroupingPorts {
  session: () => ChatSessionDetail | null;
  nodes: Ref<any[]>;
  edges: Ref<any[]>;
  createData: (
    session: ChatSessionDetail,
    member: ChatMessageNode,
    context: GraphRenderContext
  ) => any;
  equalData: (a: any, b: any) => boolean;
  equalEdge: (a: any, b: any) => boolean;
  presentEdge: (path: Set<string>, source: string, target: string) => any;
  updateNode?: (id: string, data: any) => boolean;
  updateEdge?: (id: string, data: any) => boolean;
  addNodes?: (nodes: any[]) => void;
  addEdges?: (edges: any[]) => void;
}

export function useGraphGrouping(ports: GroupingPorts) {
  let groupById = new Map<string, GraphNodeGroup>();
  let memberToGroupId = new Map<string, string>();
  let flowById = new Map<string, any>();
  let context: GraphRenderContext;
  let sessionId: string | null = null;
  const identities = new Map<string, string>();
  watch(ports.nodes, (nodes) => {
    for (const node of nodes)
      if (flowById.has(node.id)) flowById.set(node.id, node);
  });
  const selected = new Map<string, string>();
  const choices = new Map<string, boolean>();

  function clear() {
    groupById.clear();
    memberToGroupId.clear();
    flowById.clear();
    selected.clear();
    choices.clear();
    identities.clear();
    sessionId = null;
  }

  function resolveTarget(groupId: string) {
    const group = groupById.get(groupId);
    if (!group) return groupId;
    const explicit = selected.get(groupId);
    if (explicit) {
      if (group.members.some((m) => m.id === explicit)) return explicit;
      selected.set(groupId, group.tailId);
      return group.tailId;
    }
    const active = ports.session()?.activeLeafId;
    return (
      group.members.find((m) => m.id === active)?.id ??
      group.activityNode?.id ??
      group.tailId
    );
  }

  function createData(group: GraphNodeGroup, session: ChatSessionDetail) {
    const members = group.members.map((message) => ({
      message,
      data: ports.createData(session, message, context),
    }));
    const actor =
      members.find((m) => m.message.id === group.actor.id) ?? members[0];
    const active = members.find((m) => m.data.isActiveLeaf);
    // 只有真正展开为分组卡片的链条才需要容纳过程条与分段列表的宽度下限。
    const nodeWidth =
      group.members.length > 1
        ? Math.max(actor.data.nodeWidth ?? 0, GRAPH_NODE_GROUP_WIDTH_MIN)
        : actor.data.nodeWidth;
    return {
      ...actor.data,
      colors: active?.data.colors ?? actor.data.colors,
      isActiveLeaf: !!active,
      isEnabled: members.some((m) => m.data.isEnabled),
      nodeWidth,
      _nodeDepth: context.nodeDepthMap.get(group.id) ?? 0,
      // Source messages stay reactive in child components; Vue Flow need not traverse their payloads.
      group: markRaw(group),
      memberData: markRaw(members),
      selectedMemberId: resolveTarget(group.id),
    };
  }

  function sameData(a: any, b: any) {
    return (
      ports.equalData(a, b) &&
      a.selectedMemberId === b.selectedMemberId &&
      a.memberData?.length === b.memberData.length &&
      b.memberData.every(
        (m: any, i: number) =>
          a.memberData[i].message === m.message &&
          ports.equalData(a.memberData[i].data, m.data)
      ) &&
      JSON.stringify(
        a.group?.slots.map((s: any) => [
          s.id,
          s.title,
          s.expanded,
          s.active,
          s.failedToolCallCount,
          s.members.map((m: any) => m.id),
        ])
      ) ===
        JSON.stringify(
          b.group.slots.map((s: any) => [
            s.id,
            s.title,
            s.expanded,
            s.active,
            s.failedToolCallCount,
            s.members.map((m: any) => m.id),
          ])
        )
    );
  }

  function commitData(groupId: string, session: ChatSessionDetail) {
    const group = groupById.get(groupId);
    const flow = flowById.get(groupId);
    if (!group || !flow) return;
    const current = refreshGraphGroup(
      { ...group, members: group.members.map((m) => session.nodes![m.id]) },
      choices
    );
    groupById.set(groupId, current);
    const data = createData(current, session);
    if (sameData(flow.data, data)) return;
    ports.updateNode?.(groupId, data);
    flow.data = data;
    flowById.set(groupId, flow);
  }

  function buildEdges(session: ChatSessionDetail) {
    const result: any[] = [];
    for (const group of groupById.values()) {
      const head = session.nodes![group.headId];
      let parent = head.parentId;
      if (
        head.metadata?.isCompressionNode &&
        context.nodeRepresentativeMap.size &&
        context.logicalParentMap.has(head.id) &&
        context.nodeRepresentativeMap.has(
          head.metadata.compressedNodeIds?.[0] ?? ""
        )
      )
        parent = context.logicalParentMap.get(head.id)!;
      if (!parent) continue;
      parent = context.nodeRepresentativeMap.get(parent) ?? parent;
      const source = memberToGroupId.get(parent);
      if (!source || source === group.id) continue;
      result.push({
        id: `${source}-${group.id}`,
        source,
        target: group.id,
        ...ports.presentEdge(
          context.activePathSet,
          groupById.get(source)!.tailId,
          group.headId
        ),
      });
    }
    return result;
  }

  function update(
    session: ChatSessionDetail,
    nextContext: GraphRenderContext,
    reset = false
  ) {
    if (sessionId !== session.id) {
      clear();
      sessionId = session.id;
    }
    context = nextContext;
    const projection = projectGraphPresentation(
      session.nodes ?? {},
      session.rootNodeId,
      context.compressedOwnerById,
      choices
    );
    groupById = projection.groupById;
    memberToGroupId = projection.memberToGroupId;
    const oldFlows = new Map(ports.nodes.value.map((n) => [n.id, n]));
    const oldEdges = new Map(ports.edges.value.map((e) => [e.id, e]));
    const edges = buildEdges(session).map((e) =>
      ports.equalEdge(oldEdges.get(e.id), e) ? oldEdges.get(e.id) : e
    );
    context.nodeDepthMap = buildGraphNodeDepthMap(
      graphTopology(projection.groups, edges)
    );
    const nextFlows = projection.groups.map((group) => {
      const previous = oldFlows.get(group.id);
      const data = createData(group, session);
      if (previous && !reset) {
        if (!sameData(previous.data, data)) {
          ports.updateNode?.(group.id, data);
          previous.data = data;
        }
        return previous;
      }
      const parent = edges.find((e) => e.target === group.id)?.source;
      const parentNode = parent ? oldFlows.get(parent) : null;
      return {
        id: group.id,
        type: "custom",
        position:
          parentNode && !reset
            ? { x: parentNode.position.x, y: parentNode.position.y + 240 }
            : { x: 0, y: 0 },
        data,
      };
    });
    flowById = new Map(nextFlows.map((n) => [n.id, n]));
    const changed =
      reset ||
      nextFlows.length !== ports.nodes.value.length ||
      nextFlows.some((n, i) => n !== ports.nodes.value[i]) ||
      edges.length !== ports.edges.value.length ||
      edges.some((e, i) => e !== ports.edges.value[i]);
    if (changed) {
      ports.nodes.value = nextFlows;
      ports.edges.value = edges;
    }
    for (const id of selected.keys())
      if (!groupById.has(id)) selected.delete(id);
    const slotIds = new Set(
      projection.groups.flatMap((g) => g.slots.map((s) => s.id))
    );
    for (const id of choices.keys()) if (!slotIds.has(id)) choices.delete(id);
    identities.clear();
    for (const node of Object.values(session.nodes ?? {}))
      identities.set(node.id, graphIdentitySignature(node));
    return changed;
  }

  function append(
    session: ChatSessionDetail,
    nextContext: GraphRenderContext,
    previousParents: ReadonlyMap<string, string | null>
  ) {
    if (!ports.addNodes || !ports.addEdges || sessionId !== session.id)
      return false;
    const source = session.nodes!;
    const added = Object.values(source).filter(
      (n) => !previousParents.has(n.id)
    );
    if (
      !added.length ||
      Object.keys(source).length !== previousParents.size + added.length
    )
      return false;
    for (const [id, parent] of previousParents)
      if (
        !source[id] ||
        source[id].parentId !== parent ||
        identities.get(id) !== graphIdentitySignature(source[id])
      )
        return false;
    if (
      added.some(
        (n) =>
          n.metadata?.isCompressionNode ||
          nextContext.compressedOwnerById.has(n.id)
      )
    )
      return false;
    const nextGroups = new Map(groupById);
    const nextMembers = new Map(memberToGroupId);
    const childCount = new Map<string, number>();
    for (const parent of previousParents.values())
      if (parent) childCount.set(parent, (childCount.get(parent) ?? 0) + 1);
    const changed = new Set<string>();
    const pending = new Map(added.map((n) => [n.id, n]));
    while (pending.size) {
      let progress = false;
      for (const [id, node] of pending) {
        if (node.parentId && pending.has(node.parentId)) continue;
        const parentGroupId = node.parentId
          ? nextMembers.get(node.parentId)
          : undefined;
        const parentGroup = parentGroupId
          ? nextGroups.get(parentGroupId)
          : undefined;
        if (parentGroup && parentGroup.tailId !== node.parentId) return false;
        const parent = node.parentId ? source[node.parentId] : undefined;
        if (
          parentGroup &&
          parent &&
          parent.id !== session.rootNodeId &&
          !(childCount.get(parent.id) ?? 0) &&
          !boundary(parent) &&
          !boundary(node) &&
          nextContext.compressedOwnerById.get(parent.id) ===
            nextContext.compressedOwnerById.get(id) &&
          canAppendGraphMember(parentGroup, node)
        ) {
          nextGroups.set(
            parentGroup.id,
            refreshGraphGroup(
              { ...parentGroup, members: [...parentGroup.members, node] },
              choices
            )
          );
          nextMembers.set(id, parentGroup.id);
          changed.add(parentGroup.id);
        } else {
          const group = refreshGraphGroup(
            { id, actor: node, members: [node] },
            choices
          );
          nextGroups.set(id, group);
          nextMembers.set(id, id);
          changed.add(id);
        }
        if (node.parentId)
          childCount.set(
            node.parentId,
            (childCount.get(node.parentId) ?? 0) + 1
          );
        pending.delete(id);
        progress = true;
      }
      if (!progress) return false;
    }
    const previousContext = context;
    context = nextContext;
    groupById = nextGroups;
    memberToGroupId = nextMembers;
    const edges = buildEdges(session);
    context.nodeDepthMap = buildGraphNodeDepthMap(
      graphTopology([...groupById.values()], edges)
    );
    const newNodes: any[] = [];
    for (const id of changed) {
      if (flowById.has(id)) {
        commitData(id, session);
        continue;
      }
      const group = groupById.get(id)!;
      const parentId = edges.find((e) => e.target === id)?.source;
      const parent = parentId ? flowById.get(parentId) : undefined;
      const node = {
        id,
        type: "custom",
        position: parent
          ? { x: parent.position.x, y: parent.position.y + 240 }
          : { x: 0, y: 0 },
        data: createData(group, session),
      };
      flowById.set(id, node);
      newNodes.push(node);
    }
    if (newNodes.length) ports.addNodes(newNodes);
    const existingEdges = new Set(ports.edges.value.map((e) => e.id));
    const newEdges = edges.filter((e) => !existingEdges.has(e.id));
    if (newEdges.length) ports.addEdges(newEdges);
    context = previousContext;
    updateActive(session, nextContext);
    for (const node of added)
      identities.set(node.id, graphIdentitySignature(node));
    return true;
  }

  function refreshMembers(ids: Iterable<string>, session: ChatSessionDetail) {
    const groups = new Set(
      [...ids]
        .map((id) => memberToGroupId.get(id))
        .filter((id): id is string => !!id)
    );
    for (const id of groups) commitData(id, session);
  }

  function updateActive(
    session: ChatSessionDetail,
    nextContext: GraphRenderContext
  ) {
    const changed = new Set<string>();
    for (const id of context.activePathSet)
      if (!nextContext.activePathSet.has(id)) changed.add(id);
    for (const id of nextContext.activePathSet)
      if (!context.activePathSet.has(id)) changed.add(id);
    if (context.activeLeafId) changed.add(context.activeLeafId);
    if (nextContext.activeLeafId) changed.add(nextContext.activeLeafId);
    context = nextContext;
    refreshMembers(changed, session);
    for (const edge of ports.edges.value) {
      const source = groupById.get(edge.source),
        target = groupById.get(edge.target);
      if (!source || !target) continue;
      const presentation = ports.presentEdge(
        context.activePathSet,
        source.tailId,
        target.headId
      );
      if (
        edge.animated === presentation.animated &&
        edge.style?.stroke === presentation.style.stroke
      )
        continue;
      ports.updateEdge?.(edge.id, presentation);
      Object.assign(edge, presentation);
    }
  }

  function selectMember(groupId: string, memberId: string) {
    if (!groupById.get(groupId)?.members.some((m) => m.id === memberId)) return;
    selected.set(groupId, memberId);
    const session = ports.session();
    if (session) commitData(groupId, session);
  }

  function toggleProcess(groupId: string, slotId: string) {
    const slot = groupById.get(groupId)?.slots.find((s) => s.id === slotId);
    if (!slot) return;
    choices.set(slotId, !slot.expanded);
    const session = ports.session();
    if (session) commitData(groupId, session);
  }

  function prepareLocation(messageId: string) {
    const groupId = memberToGroupId.get(messageId);
    if (!groupId) return messageId;
    const slot = groupById
      .get(groupId)!
      .slots.find((s) => s.members.some((m) => m.id === messageId));
    if (slot?.kind === "process") choices.set(slot.id, true);
    selectMember(groupId, messageId);
    return groupId;
  }

  return {
    clear,
    update,
    append,
    refreshMembers,
    updateActive,
    resolveTarget,
    selectMember,
    toggleProcess,
    prepareLocation,
    size: () => groupById.size,
    group: (id: string) => groupById.get(id),
    groupId: (id: string) => memberToGroupId.get(id) ?? id,
  };
}
