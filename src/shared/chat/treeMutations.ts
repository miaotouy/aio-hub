// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatSessionDetail } from "./session";
import type { ChatMessageNode } from "../../tools/llm-chat/types/message";
import type { HistoryActionTag } from "../../tools/llm-chat/types/history";
import type { Asset } from "../../types/asset-management";
import {
  cloneVirtualAttachments,
  normalizeVirtualAttachments,
} from "../../tools/llm-chat/utils/virtualAttachments";
import {
  jumpTreeHistory,
  recordTreeHistory,
  resetTreeHistory,
} from "./history";
import { canonicalizeMessageRole, clearNodeTokenCache } from "./content";
import { treeFail, type SessionTreeMutation } from "./tree";

const clone = <T>(value: T): T => structuredClone(value);
export function cleanMetadataForClone(
  metadata?: Record<string, any>
): Record<string, any> | undefined {
  if (!metadata) return undefined;
  const clean = { ...metadata };
  for (const field of [
    "error",
    "usage",
    "contentTokens",
    "tokenCount",
    "tokenCountEstimated",
    "reasoningContent",
    "reasoningStartTime",
    "reasoningEndTime",
    "reasoningActive",
    "reasoningActiveSince",
    "reasoningDurationMs",
    "requestStartTime",
    "requestEndTime",
    "firstTokenTime",
    "tokensPerSecond",
    "lastCalcHash",
    "translation",
    "isQueued",
  ])
    delete clean[field];
  return clean;
}
function nodeIn(session: ChatSessionDetail, id: string): ChatMessageNode {
  if (
    typeof id !== "string" ||
    !Object.prototype.hasOwnProperty.call(session.nodes, id)
  )
    treeFail("消息节点已被删除，请重新加载会话", "SESSION_NODE_NOT_FOUND");
  return session.nodes[id];
}
function nonRoot(session: ChatSessionDetail, id: string): ChatMessageNode {
  const node = nodeIn(session, id);
  if (id === session.rootNodeId || !node.parentId)
    treeFail("此操作需要选择根节点以外的消息");
  return node;
}
export function deleteTreeNode(
  session: ChatSessionDetail,
  nodeId: string
): ChatMessageNode[] {
  const node = nonRoot(session, nodeId);
  const parent = nodeIn(session, node.parentId!);
  const ids = new Set([nodeId]);
  if (node.metadata?.isCompressionNode) {
    parent.childrenIds.splice(
      parent.childrenIds.indexOf(nodeId),
      1,
      ...node.childrenIds
    );
    for (const child of node.childrenIds)
      nodeIn(session, child).parentId = parent.id;
  } else {
    const pending = [...node.childrenIds];
    while (pending.length) {
      const id = pending.pop()!;
      if (ids.has(id)) treeFail("消息树存在循环关系");
      ids.add(id);
      pending.push(...nodeIn(session, id).childrenIds);
    }
    parent.childrenIds = parent.childrenIds.filter((id) => id !== nodeId);
  }
  const deleted = [...ids].map((id) => clone(nodeIn(session, id)));
  for (const id of ids) delete session.nodes[id];
  if (ids.has(session.activeLeafId)) session.activeLeafId = parent.id;
  return deleted;
}
export function reparentTreeNode(
  session: ChatSessionDetail,
  nodeId: string,
  parentId: string,
  subtree: boolean
): boolean {
  const node = nonRoot(session, nodeId),
    parent = nodeIn(session, parentId);
  let cursor: ChatMessageNode | undefined = parent;
  const seen = new Set<string>();
  while (cursor) {
    if (cursor.id === nodeId || seen.has(cursor.id))
      treeFail("无法移动到当前节点或其后代节点下");
    seen.add(cursor.id);
    cursor = cursor.parentId ? nodeIn(session, cursor.parentId) : undefined;
  }
  if (node.parentId === parentId) return true;
  const previous = nodeIn(session, node.parentId!);
  previous.childrenIds = previous.childrenIds.filter((id) => id !== nodeId);
  if (!subtree) {
    previous.childrenIds.push(...node.childrenIds);
    for (const id of node.childrenIds)
      nodeIn(session, id).parentId = previous.id;
    node.childrenIds = [];
  }
  node.parentId = parentId;
  parent.childrenIds.push(nodeId);
  return true;
}
function applyData(node: ChatMessageNode, updates: Partial<ChatMessageNode>) {
  if (!updates || typeof updates !== "object" || Array.isArray(updates))
    treeFail("消息数据格式无效");
  const protectedFields = new Set([
    "id",
    "parentId",
    "childrenIds",
    "lastSelectedChildId",
    "__proto__",
    "constructor",
    "prototype",
  ]);
  for (const [key, value] of Object.entries(updates)) {
    if (!protectedFields.has(key))
      Object.defineProperty(node, key, {
        value: clone(value),
        writable: true,
        enumerable: true,
        configurable: true,
      });
  }
  if ("virtualAttachments" in updates)
    node.virtualAttachments = normalizeVirtualAttachments(
      updates.virtualAttachments
    );
  if (
    typeof node.content !== "string" ||
    !["user", "assistant", "system", "tool"].includes(node.role) ||
    !["generating", "waiting", "queued", "complete", "error"].includes(
      node.status
    ) ||
    (node.isEnabled !== undefined && typeof node.isEnabled !== "boolean") ||
    (node.attachments !== undefined && !Array.isArray(node.attachments)) ||
    (node.metadata !== undefined &&
      (!node.metadata ||
        typeof node.metadata !== "object" ||
        Array.isArray(node.metadata)))
  )
    treeFail("消息正文、角色、附件或元数据格式无效");
}
export function createEditedTreeBranch(
  session: ChatSessionDetail,
  nodeId: string,
  content: string,
  attachments: Asset[] | undefined,
  nodeData: Partial<ChatMessageNode> | undefined,
  id: string,
  now: string
): ChatMessageNode {
  const source = nonRoot(session, nodeId);
  const node: ChatMessageNode = {
    id,
    parentId: source.parentId,
    childrenIds: [],
    role: source.role,
    content,
    status: "complete",
    isEnabled: true,
    timestamp: now,
    metadata: cleanMetadataForClone(source.metadata) ?? {},
    ...(attachments === undefined ? {} : { attachments: clone(attachments) }),
  };
  if (nodeData) applyData(node, nodeData);
  node.id = id;
  node.timestamp = now;
  delete node.updatedAt;
  if (["generating", "waiting", "queued"].includes(node.status))
    node.status = "complete";
  if (node.metadata) {
    delete node.metadata.isQueued;
    node.metadata.reasoningActive = false;
  }
  node.virtualAttachments = cloneVirtualAttachments(
    normalizeVirtualAttachments(
      nodeData?.virtualAttachments ?? source.virtualAttachments
    ),
    true
  );
  session.nodes[id] = node;
  nodeIn(session, source.parentId!).childrenIds.push(id);
  return node;
}
/** Pure core shared by Bun and an unsaved new-session draft. Never receives client deltas. */
export function applyTreeMutation(
  session: ChatSessionDetail,
  mutation: SessionTreeMutation,
  makeId = () => "node-" + crypto.randomUUID(),
  now = new Date()
): string | undefined {
  if (!mutation || typeof mutation !== "object") treeFail("消息操作格式无效");
  const millis = now.getTime(),
    timestamp = now.toISOString();
  if (mutation.kind === "clearHistory") {
    resetTreeHistory(session, millis);
    return;
  }
  if (
    mutation.kind === "undo" ||
    mutation.kind === "redo" ||
    mutation.kind === "jump"
  ) {
    const target =
      mutation.kind === "jump"
        ? mutation.historyIndex
        : session.historyIndex + (mutation.kind === "undo" ? -1 : 1);
    jumpTreeHistory(session, target);
    return;
  }
  if (!("nodeId" in mutation)) treeFail("无法识别消息操作");
  const node = nodeIn(session, mutation.nodeId),
    before = clone(session.nodes);
  let targetNodeId = node.id;
  let tag: HistoryActionTag;
  if (["edit", "branch", "branchFromEdit"].includes(mutation.kind)) {
    for (const id of nodeIn(session, session.rootNodeId).childrenIds) {
      const child = nodeIn(session, id);
      if (child.metadata?.isGreeting && child.metadata.greetingLive)
        child.metadata.greetingLive = false;
    }
  }
  switch (mutation.kind) {
    case "edit":
      if (node.role !== "user" && node.role !== "assistant")
        treeFail("请选择用户或助手消息进行正文编辑");
      if (
        typeof mutation.content !== "string" ||
        (mutation.attachments !== undefined &&
          !Array.isArray(mutation.attachments))
      )
        treeFail("消息正文或附件格式无效");
      node.content = mutation.content;
      if (mutation.attachments !== undefined) {
        if (mutation.attachments.length)
          node.attachments = clone(mutation.attachments);
        else delete node.attachments;
      }
      node.updatedAt = timestamp;
      clearNodeTokenCache(node);
      tag = "NODE_EDIT";
      break;
    case "update":
      applyData(node, mutation.updates);
      node.updatedAt = timestamp;
      clearNodeTokenCache(node);
      tag = "NODE_DATA_UPDATE";
      break;
    case "toggle":
      node.isEnabled = !(node.isEnabled ?? true);
      tag = "NODE_TOGGLE_ENABLED";
      break;
    case "delete":
      deleteTreeNode(session, node.id);
      tag = "NODES_DELETE";
      break;
    case "graft":
    case "move":
      reparentTreeNode(
        session,
        node.id,
        mutation.parentId,
        mutation.kind === "graft"
      );
      tag = mutation.kind === "graft" ? "BRANCH_GRAFT" : "NODE_MOVE";
      break;
    case "branch": {
      if (node.role !== "user" && node.role !== "assistant")
        treeFail("请选择用户或助手消息创建分支");
      const created = createEditedTreeBranch(
        session,
        node.id,
        node.content,
        node.attachments,
        undefined,
        makeId(),
        timestamp
      );
      if (
        node.role === "user" &&
        !node.metadata?.userProfileId &&
        !node.metadata?.isGreeting &&
        mutation.userIdentity
      ) {
        for (const field of [
          "userProfileId",
          "userProfileName",
          "userProfileIcon",
        ] as const) {
          const value = mutation.userIdentity[field];
          if (value !== undefined) {
            if (typeof value !== "string") treeFail("用户显示身份格式无效");
            created.metadata![field] = value;
          }
        }
      }
      targetNodeId = created.id;
      tag = "BRANCH_CREATE";
      break;
    }
    case "branchFromEdit": {
      if (
        typeof mutation.content !== "string" ||
        (mutation.attachments !== undefined &&
          !Array.isArray(mutation.attachments))
      )
        treeFail("消息正文或附件格式无效");
      const created = createEditedTreeBranch(
        session,
        node.id,
        mutation.content,
        mutation.attachments,
        mutation.nodeData,
        makeId(),
        timestamp
      );
      targetNodeId = created.id;
      tag = "BRANCH_CREATE_FROM_EDIT";
      break;
    }
    case "translation":
      node.metadata ??= {};
      node.metadata.translation = clone(mutation.translation) as NonNullable<
        ChatMessageNode["metadata"]
      >["translation"];
      tag = "NODE_DATA_UPDATE";
      break;
    default:
      treeFail("无法识别消息操作");
  }
  for (const current of Object.values(session.nodes))
    canonicalizeMessageRole(current);
  recordTreeHistory(
    session,
    before,
    tag,
    {
      sourceNodeId: node.id,
      targetNodeId,
      ...("parentId" in mutation
        ? { destinationNodeId: mutation.parentId }
        : {}),
    },
    millis
  );
  return targetNodeId;
}
