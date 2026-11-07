// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatSessionDetail } from "./session";
import type { ChatMessageNode } from "../../tools/llm-chat/types/message";
import type {
  HistoryEntry,
  HistoryDelta,
  HistoryActionTag,
  HistoryContext,
} from "../../tools/llm-chat/types/history";
import { stableJson } from "../runtime/json";
import type { JsonValue } from "../runtime/tools";
import { clearNodeTokenCache, NODE_TOKEN_CACHE_FIELDS } from "./content";
import { treeFail } from "./tree";

type Nodes = Record<string, ChatMessageNode>;
const copy = <T>(value: T): T => structuredClone(value);
const key = (value: unknown) => stableJson(value as JsonValue);
function historyNodeContent(node: ChatMessageNode): ChatMessageNode {
  const value = {
    ...node,
    ...(node.metadata ? { metadata: { ...node.metadata } } : {}),
  };
  clearNodeTokenCache(value);
  if (value.metadata && !Object.keys(value.metadata).length)
    delete value.metadata;
  return value;
}
function historyContentKey(nodes: Nodes): string {
  return key(
    Object.fromEntries(
      Object.entries(nodes).map(([id, node]) => [id, historyNodeContent(node)])
    )
  );
}
export function resetTreeHistory(
  session: ChatSessionDetail,
  now = Date.now()
): void {
  session.history = [
    {
      isSnapshot: true,
      actionTag: "INITIAL_STATE",
      timestamp: now,
      context: {},
      snapshot: copy(session.nodes),
    },
  ];
  session.historyIndex = 0;
}
/** Replay legacy deltas too; malformed history fails without modifying live content. */
export function historyNodes(session: ChatSessionDetail, index: number): Nodes {
  if (!Number.isInteger(index) || index < 0 || index >= session.history.length)
    treeFail("历史记录已变化，请重新加载后选择", "SESSION_HISTORY_UNAVAILABLE");
  let anchor = index;
  while (anchor >= 0 && !session.history[anchor].isSnapshot) anchor--;
  if (anchor < 0)
    treeFail(
      "撤销记录缺少起始快照，请重新加载会话",
      "SESSION_HISTORY_UNAVAILABLE"
    );
  const snapshot = session.history[anchor];
  if (!snapshot.isSnapshot) treeFail("撤销记录缺少起始快照");
  let nodes = copy(snapshot.snapshot);
  function relation(
    change: Extract<
      HistoryDelta,
      { type: "create" }
    >["payload"]["relationChange"]
  ) {
    if (nodes[change.nodeId])
      nodes[change.nodeId].parentId = change.newParentId;
    for (const [id, children] of Object.entries(change.affectedParents ?? {})) {
      if (!nodes[id])
        treeFail("撤销记录中的父节点已缺失", "SESSION_HISTORY_UNAVAILABLE");
      nodes[id].childrenIds = [...children.newChildren];
    }
  }
  for (let i = anchor + 1; i <= index; i++) {
    const entry = session.history[i];
    if (entry.isSnapshot) {
      nodes = copy(entry.snapshot);
      continue;
    }
    for (const delta of entry.deltas) {
      switch (delta.type) {
        case "create":
          nodes[delta.payload.node.id] = copy(delta.payload.node);
          relation(delta.payload.relationChange);
          break;
        case "delete":
          relation(delta.payload.relationChange);
          delete nodes[delta.payload.deletedNode.id];
          break;
        case "update":
          nodes[delta.payload.nodeId] = copy(delta.payload.finalNodeState);
          break;
        case "relation":
          delta.payload.changes.forEach(relation);
          break;
        case "active_leaf_change":
          break;
        default:
          treeFail("撤销记录包含无法识别的变化", "SESSION_HISTORY_UNAVAILABLE");
      }
    }
  }
  return nodes;
}
export function jumpTreeHistory(
  session: ChatSessionDetail,
  target: number
): void {
  if (
    historyContentKey(historyNodes(session, session.historyIndex)) !==
    historyContentKey(session.nodes)
  )
    treeFail(
      "消息内容已在生成或更新，请重新加载后查看历史",
      "SESSION_HISTORY_DIVERGED"
    );
  const nodes = historyNodes(session, target);
  for (const [id, node] of Object.entries(nodes)) {
    const current = session.nodes[id];
    clearNodeTokenCache(node);
    if (
      current &&
      key(historyNodeContent(current)) === key(historyNodeContent(node))
    ) {
      for (const field of NODE_TOKEN_CACHE_FIELDS) {
        const value = current.metadata?.[field];
        if (value !== undefined) {
          node.metadata ??= {};
          Object.assign(node.metadata, { [field]: value });
        }
      }
    }
  }
  session.nodes = nodes;
  session.historyIndex = target;
}
/** Record the actual before/after tree, including every touched parent and compression child. */
export function recordTreeHistory(
  session: ChatSessionDetail,
  before: Nodes,
  actionTag: HistoryActionTag,
  context: HistoryContext,
  now = Date.now()
): void {
  if (key(before) === key(session.nodes)) return;
  let aligned = false;
  try {
    aligned =
      historyContentKey(historyNodes(session, session.historyIndex)) ===
      historyContentKey(before);
  } catch {
    /* Old history may have lost its first anchor. Keep the actual tree. */
  }
  if (!aligned) {
    session.history = [
      {
        isSnapshot: true,
        actionTag: "INITIAL_STATE",
        timestamp: now,
        context: {},
        snapshot: copy(before),
      },
    ];
    session.historyIndex = 0;
  }
  session.history = session.history.slice(0, session.historyIndex + 1);
  const deltas: HistoryDelta[] = [];
  for (const [id, node] of Object.entries(before)) {
    const next = session.nodes[id];
    if (!next)
      deltas.push({
        type: "delete",
        payload: {
          deletedNode: copy(node),
          relationChange: {
            nodeId: id,
            oldParentId: node.parentId,
            newParentId: null,
          },
        },
      });
    else if (key(node) !== key(next))
      deltas.push({
        type: "update",
        payload: {
          nodeId: id,
          previousNodeState: copy(node),
          finalNodeState: copy(next),
        },
      });
  }
  for (const [id, node] of Object.entries(session.nodes))
    if (!before[id])
      deltas.push({
        type: "create",
        payload: {
          node: copy(node),
          relationChange: {
            nodeId: id,
            oldParentId: null,
            newParentId: node.parentId,
          },
        },
      });
  let sinceSnapshot = 0;
  for (
    let i = session.history.length - 1;
    i >= 0 && !session.history[i].isSnapshot;
    i--
  )
    sinceSnapshot++;
  const base = {
    actionTag,
    context: { ...context, affectedNodeCount: deltas.length },
    timestamp: now,
  };
  const entry: HistoryEntry =
    deltas.length > 30 || sinceSnapshot >= 15
      ? { ...base, isSnapshot: true, snapshot: copy(session.nodes) }
      : { ...base, isSnapshot: false, deltas };
  session.history.push(entry);
  if (session.history.length > 50) {
    const first = session.history.length - 50;
    const anchor = historyNodes(session, first);
    session.history = session.history.slice(first);
    session.history[0] = {
      ...session.history[0],
      isSnapshot: true,
      snapshot: anchor,
    };
  }
  session.historyIndex = session.history.length - 1;
}
