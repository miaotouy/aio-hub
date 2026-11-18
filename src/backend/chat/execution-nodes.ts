// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import type { SingleNodeExecutionPorts } from "./execution/single-node-executor";
import { reparentTreeNode } from "../../shared/chat/treeMutations";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import { fail } from "./document";
/** Backend execution uses the same tree relationships; reading-position fields stay local to the lane. */
export const executionNodes: SingleNodeExecutionPorts["nodes"] = {
  createNode: (config) => ({
    ...config,
    content:
      typeof config.content === "string"
        ? textMessageParts(config.content)
        : config.content,
    id: "node-" + crypto.randomUUID(),
    childrenIds: [],
    status: config.status ?? "complete",
    isEnabled: config.isEnabled !== false,
    timestamp: new Date().toISOString(),
    metadata: config.metadata ?? {},
  }),
  addNodeToSession: (session, node) => {
    session.nodes[node.id] = node;
    if (
      node.parentId &&
      !session.nodes[node.parentId].childrenIds.includes(node.id)
    )
      session.nodes[node.parentId].childrenIds.push(node.id);
  },
  reparentSubtree: (session, childId, parentId) =>
    reparentTreeNode(session, childId, parentId, true),
  getNodePath: (session, id) => {
    const path = [],
      seen = new Set<string>();
    for (let current: string | null = id; current;) {
      if (seen.has(current))
        fail("INVALID_SESSION_TREE", "会话消息关系异常，请重新加载");
      seen.add(current);
      const node: ChatMessageNode | undefined = session.nodes[current];
      if (!node) break;
      if (node.isEnabled !== false) path.unshift(node);
      current = node.parentId;
    }
    return path;
  },
  updateActiveLeaf: (session, id) => {
    if (!session.nodes[id]) return;
    session.activeLeafId = id;
    const seen = new Set<string>();
    for (let current: string | null = id; current;) {
      if (seen.has(current))
        fail("INVALID_SESSION_TREE", "会话消息关系异常，请重新加载");
      seen.add(current);
      const node: ChatMessageNode | undefined = session.nodes[current];
      if (!node?.parentId) break;
      const parent = session.nodes[node.parentId];
      if (!parent) break;
      if (parent.childrenIds.includes(current))
        parent.lastSelectedChildId = current;
      current = node.parentId;
    }
  },
};
