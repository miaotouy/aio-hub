// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { ChatSessionDetail } from "../../../shared/chat/session";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type { NodeRelationChange } from "../../../shared/chat/types/history";

/**
 * 提取节点关系变更（用于历史记录）
 *
 * 计算节点在创建或删除操作前后的父子关系变化
 */
export function extractRelationChange(
  session: ChatSessionDetail,
  node: ChatMessageNode,
  operation: "delete" | "create"
): NodeRelationChange {
  const oldParentId = operation === "delete" ? node.parentId : null;
  const newParentId = operation === "create" ? node.parentId : null;
  const affectedParents: NodeRelationChange["affectedParents"] = {};

  if (oldParentId && session.nodes) {
    const oldParent = session.nodes[oldParentId];
    if (oldParent) {
      affectedParents[oldParentId] = {
        oldChildren: [...oldParent.childrenIds],
        newChildren: oldParent.childrenIds.filter((id) => id !== node.id),
      };
    }
  }

  if (newParentId && session.nodes) {
    const newParent = session.nodes[newParentId];
    if (newParent) {
      affectedParents[newParentId] = {
        oldChildren: [...newParent.childrenIds],
        newChildren: [...newParent.childrenIds, node.id],
      };
    }
  }

  return {
    nodeId: node.id,
    oldParentId,
    newParentId,
    affectedParents,
  };
}

/**
 * 捕获嫁接操作的关系变更
 */
export function captureRelationChangesForGraft(
  session: ChatSessionDetail,
  nodeId: string,
  newParentId: string
): NodeRelationChange[] {
  if (!session.nodes) return [];
  const node = session.nodes[nodeId];
  if (!node) return [];
  const oldParentId = node.parentId;
  const affectedParents: NodeRelationChange["affectedParents"] = {};

  if (oldParentId) {
    const oldParent = session.nodes[oldParentId];
    if (oldParent) {
      affectedParents[oldParentId] = {
        oldChildren: [...oldParent.childrenIds],
        newChildren: oldParent.childrenIds.filter((id) => id !== nodeId),
      };
    }
  }

  const newParent = session.nodes?.[newParentId];
  if (newParent) {
    affectedParents[newParentId] = {
      oldChildren: [...newParent.childrenIds],
      newChildren: [...newParent.childrenIds, nodeId],
    };
  }

  return [
    {
      nodeId,
      oldParentId,
      newParentId,
      affectedParents,
    },
  ];
}

/**
 * 捕获移动操作的关系变更（目前逻辑与嫁接相同）
 */
export function captureRelationChangesForMove(
  session: ChatSessionDetail,
  nodeId: string,
  newParentId: string
): NodeRelationChange[] {
  return captureRelationChangesForGraft(session, nodeId, newParentId);
}
