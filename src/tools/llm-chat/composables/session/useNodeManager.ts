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

import { textMessageParts } from "../../../../shared/chat/content";
import {
  cleanMetadataForClone,
  deleteTreeNode,
  reparentTreeNode,
  createEditedTreeBranch,
} from "@/shared/chat/treeMutations";
/**
 * 节点管理 Composable
 * 负责树形对话历史的节点操作逻辑
 */

import type { ChatSessionDetail } from "../../../../shared/chat/session";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import type { Asset } from "@/types/asset-management";
import { BranchNavigator } from "../../utils/BranchNavigator";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { getLocalISOString } from "@/utils/time";

const logger = createModuleLogger("llm-chat/node-manager");
const errorHandler = createModuleErrorHandler("llm-chat/node-manager");

/**
 * 创建节点的配置
 */
export type { CreateNodeConfig } from "../../../../backend/chat/execution/types";
import type { CreateNodeConfig } from "../../../../backend/chat/execution/types";

/**
 * 节点管理器
 */
export function useNodeManager() {
  /**
   * 生成唯一的节点 ID
   */
  const generateNodeId = (): string => {
    return `node-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  };
  /**
   * 创建新节点
   */
  const createNode = (config: CreateNodeConfig): ChatMessageNode => {
    const nodeId = generateNodeId();
    const now = getLocalISOString();

    return {
      id: nodeId,
      parentId: config.parentId,
      childrenIds: [],
      content:
        typeof config.content === "string"
          ? textMessageParts(config.content)
          : config.content,
      role: config.role,
      status: config.status || "complete",
      isEnabled: config.isEnabled !== false,
      timestamp: now,
      metadata: config.metadata || {},
      attachments: config.attachments,
      name: config.name,
    };
  };

  /**
   * 将节点添加到会话（更新父子关系）
   */
  const addNodeToSession = (
    session: ChatSessionDetail,
    node: ChatMessageNode
  ): void => {
    if (!session.nodes) session.nodes = {};

    // 添加节点到会话
    session.nodes[node.id] = node;

    // 更新父节点的 childrenIds
    if (node.parentId) {
      const parentNode = session.nodes[node.parentId];
      if (parentNode && !parentNode.childrenIds.includes(node.id)) {
        parentNode.childrenIds.push(node.id);
      }
    }

    logger.debug("节点已添加到会话", {
      sessionId: session.id,
      nodeId: node.id,
      role: node.role,
      parentId: node.parentId,
    });
  };

  /**
   * 递归禁用节点及其所有子节点
   */
  const disableNodeTree = (
    session: ChatSessionDetail,
    nodeId: string
  ): void => {
    if (!session.nodes) return;
    const node = session.nodes[nodeId];
    if (!node) {
      logger.warn("禁用节点失败：节点不存在", {
        sessionId: session.id,
        nodeId,
      });
      return;
    }

    // 禁用当前节点
    node.isEnabled = false;

    // 递归禁用所有子节点
    node.childrenIds.forEach((childId) => {
      disableNodeTree(session, childId);
    });

    logger.debug("节点树已禁用", {
      sessionId: session.id,
      nodeId,
      childrenCount: node.childrenIds.length,
    });
  };

  /**
   * 创建消息对（用户消息 + 助手消息）
   * 返回创建的两个节点
   */
  const createMessagePair = (
    session: ChatSessionDetail,
    userContent: string,
    currentLeafId: string
  ): {
    userNode: ChatMessageNode;
    assistantNode: ChatMessageNode;
  } => {
    // 创建用户消息节点
    const userNode = createNode({
      role: "user",
      content: userContent,
      parentId: currentLeafId,
      status: "complete",
    });

    // 创建助手消息节点（初始为空，等待请求发出后的首个内容）
    const assistantNode = createNode({
      role: "assistant",
      content: "",
      parentId: userNode.id,
      status: "waiting",
    });

    // 建立父子关系
    userNode.childrenIds.push(assistantNode.id);

    // 添加到会话
    addNodeToSession(session, userNode);
    addNodeToSession(session, assistantNode);

    logger.info("创建消息对", {
      sessionId: session.id,
      userNodeId: userNode.id,
      assistantNodeId: assistantNode.id,
      previousLeafId: currentLeafId,
    });

    return { userNode, assistantNode };
  };

  /**
   * 创建新分支（重新生成场景）
   * 支持从用户、工具消息生成回复，或重试助手消息
   * - 用户、工具消息：创建新的助手回复作为其子节点
   * - 助手消息：沿用其直接父节点创建兄弟，保留此前的完整上下文
   */
  const createRegenerateBranch = (
    session: ChatSessionDetail,
    targetNodeId: string
  ): { assistantNode: ChatMessageNode; userNode: ChatMessageNode } | null => {
    if (!session.nodes) return null;
    const targetNode = session.nodes[targetNodeId];

    if (!targetNode) {
      logger.warn("创建重新生成分支失败：节点不存在", {
        sessionId: session.id,
        targetNodeId,
      });
      return null;
    }

    let contextNode: ChatMessageNode;
    let parentNodeId: string;

    if (targetNode.role === "user" || targetNode.role === "tool") {
      // 以选中的用户或工具消息作为上下文末节点，生成新的助手回复。
      contextNode = targetNode;
      parentNodeId = targetNode.id;

      logger.info("从上下文节点创建重新生成分支", {
        sessionId: session.id,
        targetNodeId: targetNode.id,
        role: targetNode.role,
      });
    } else if (targetNode.role === "assistant") {
      // 从助手消息重新生成：沿用实际父节点，消息角色可自由编排
      if (!targetNode.parentId) {
        logger.warn("创建重新生成分支失败：助手消息没有父节点", {
          sessionId: session.id,
          targetNodeId,
        });
        return null;
      }

      const parentNode = session.nodes[targetNode.parentId];
      if (!parentNode) {
        logger.warn("创建重新生成分支失败：父节点不存在", {
          sessionId: session.id,
          parentNodeId: targetNode.parentId,
        });
        return null;
      }

      contextNode = parentNode;
      parentNodeId = parentNode.id;

      logger.info("从助手消息创建重新生成分支", {
        sessionId: session.id,
        targetNodeId,
        parentNodeId: parentNode.id,
      });
    } else {
      logger.warn("创建重新生成分支失败：不支持的消息角色", {
        sessionId: session.id,
        targetNodeId,
        role: targetNode.role,
      });
      return null;
    }

    // 创建新的助手消息节点，重试时与原助手节点共享直接父节点
    const newAssistantNode = createNode({
      role: "assistant",
      content: "",
      parentId: parentNodeId,
      status: "waiting",
    });

    // 添加到会话
    addNodeToSession(session, newAssistantNode);

    logger.info("创建重新生成分支成功", {
      sessionId: session.id,
      targetNodeId,
      newNodeId: newAssistantNode.id,
      parentNodeId,
    });

    return { assistantNode: newAssistantNode, userNode: contextNode };
  };

  /**
   * 创建续写分支
   * - Assistant 续写：创建一个新的助手节点作为兄弟，初始内容等于原内容
   * - User 续写：创建一个新的助手节点作为子节点，初始内容为空
   */
  const createContinuationBranch = (
    session: ChatSessionDetail,
    targetNodeId: string
  ): {
    assistantNode: ChatMessageNode;
    userNode: ChatMessageNode | null;
  } | null => {
    if (!session.nodes) return null;
    const targetNode = session.nodes[targetNodeId];
    if (!targetNode) return null;

    if (targetNode.role === "assistant") {
      // Assistant 续写：创建一个新的助手节点作为兄弟
      const cleanedMetadata = cleanMetadataForClone(targetNode.metadata);

      const newAssistantNode = createNode({
        role: "assistant",
        content: targetNode.content, // 初始内容等于原内容
        parentId: targetNode.parentId,
        status: "waiting",
        metadata: {
          ...cleanedMetadata,
          continuationPrefix: targetNode.content, // 记录原始前缀，用于后续拼接校验
          isContinuation: true,
        },
      });

      addNodeToSession(session, newAssistantNode);

      // 找到对应的用户节点（父节点）
      const userNode = targetNode.parentId
        ? session.nodes[targetNode.parentId]
        : null;

      logger.info("创建 Assistant 续写分支", {
        sessionId: session.id,
        targetNodeId,
        newNodeId: newAssistantNode.id,
      });

      return { assistantNode: newAssistantNode, userNode };
    } else if (targetNode.role === "user") {
      // User 续写：创建一个新的助手节点作为子节点
      const newAssistantNode = createNode({
        role: "assistant",
        content: "", // 初始内容为空（因为是角色接力）
        parentId: targetNode.id,
        status: "waiting",
        metadata: {
          isContinuation: true,
        },
      });

      addNodeToSession(session, newAssistantNode);

      logger.info("创建 User 续写分支", {
        sessionId: session.id,
        targetNodeId,
        newNodeId: newAssistantNode.id,
      });

      return { assistantNode: newAssistantNode, userNode: targetNode };
    }

    return null;
  };

  /**
   * 更新活跃叶节点
   */
  const updateActiveLeaf = (
    session: ChatSessionDetail,
    nodeId: string
  ): boolean => {
    if (!session.nodes) return false;
    const node = session.nodes[nodeId];
    if (!node) {
      logger.warn("更新活跃叶节点失败：节点不存在", {
        sessionId: session.id,
        nodeId,
      });
      return false;
    }

    const previousLeafId = session.activeLeafId;
    session.activeLeafId = nodeId;

    // 更新路径上所有父节点的选择记忆
    BranchNavigator.updateSelectionMemory(session, nodeId);

    logger.debug("活跃叶节点已更新", {
      sessionId: session.id,
      previousLeafId,
      newLeafId: nodeId,
    });

    return true;
  };

  /**
   * 软删除节点（标记为禁用）
   */
  const softDeleteNode = (
    session: ChatSessionDetail,
    nodeId: string
  ): boolean => {
    if (!session.nodes) return false;
    const node = session.nodes[nodeId];
    if (!node) {
      logger.warn("软删除节点失败：节点不存在", {
        sessionId: session.id,
        nodeId,
      });
      return false;
    }

    node.isEnabled = false;

    logger.info("节点已软删除", {
      sessionId: session.id,
      nodeId,
      role: node.role,
    });

    return true;
  };
  /*
   * 硬删除节点（从树中移除，级联删除所有子节点）
   * @returns 返回一个包含成功状态和被删除节点完整信息的对象
   */
  const hardDeleteNode = (
    session: ChatSessionDetail,
    nodeId: string
  ): { success: boolean; deletedNodes: ChatMessageNode[] } => {
    if (!session.nodes?.[nodeId] || nodeId === session.rootNodeId)
      return { success: false, deletedNodes: [] };
    const plain = JSON.parse(JSON.stringify(session)) as ChatSessionDetail;
    const deletedNodes = deleteTreeNode(plain, nodeId);
    // Active generation and queued sends retain node references. Apply the
    // accepted relation changes without replacing surviving node objects.
    for (const deleted of deletedNodes) delete session.nodes[deleted.id];
    for (const [id, updated] of Object.entries(plain.nodes)) {
      const current = session.nodes[id];
      if (current.parentId !== updated.parentId)
        current.parentId = updated.parentId;
      if (
        current.childrenIds.length !== updated.childrenIds.length ||
        current.childrenIds.some(
          (childId, index) => childId !== updated.childrenIds[index]
        )
      )
        current.childrenIds = updated.childrenIds;
    }
    session.activeLeafId = plain.activeLeafId;
    BranchNavigator.updateSelectionMemory(session, session.activeLeafId);
    return { success: true, deletedNodes };
  };

  /**
   * 验证节点关系的完整性
   */
  const validateNodeIntegrity = (
    session: ChatSessionDetail
  ): {
    isValid: boolean;
    errors: string[];
  } => {
    const errors: string[] = [];
    if (!session.nodes) {
      return { isValid: false, errors: ["会话数据尚未加载"] };
    }

    // 检查根节点
    if (session.rootNodeId && !session.nodes[session.rootNodeId]) {
      errors.push(`根节点不存在: ${session.rootNodeId}`);
    }

    // 检查活跃叶节点
    if (session.activeLeafId && !session.nodes[session.activeLeafId]) {
      errors.push(`活跃叶节点不存在: ${session.activeLeafId}`);
    }

    // 检查所有节点的父子关系
    Object.values(session.nodes).forEach((node) => {
      // 检查父节点引用
      if (node.parentId !== null && !session.nodes![node.parentId]) {
        errors.push(`节点 ${node.id} 的父节点不存在: ${node.parentId}`);
      }

      // 检查子节点引用
      node.childrenIds.forEach((childId) => {
        if (!session.nodes![childId]) {
          errors.push(`节点 ${node.id} 的子节点不存在: ${childId}`);
        } else {
          const child = session.nodes![childId];
          if (child.parentId !== node.id) {
            errors.push(
              `节点关系不一致: ${node.id} 认为 ${childId} 是子节点，但 ${childId} 的父节点是 ${child.parentId}`
            );
          }
        }
      });
    });

    const isValid = errors.length === 0;
    if (!isValid) {
      errorHandler.handle(new Error("Node integrity check failed"), {
        userMessage: "节点完整性验证失败",
        showToUser: false,
        context: {
          sessionId: session.id,
          errorCount: errors.length,
          errors,
        },
      });
    }

    return { isValid, errors };
  };

  /**
   * 获取从根节点到指定节点的路径
   */
  const getNodePath = (
    session: ChatSessionDetail,
    targetNodeId: string
  ): ChatMessageNode[] => {
    const path: ChatMessageNode[] = [];
    if (!session.nodes) return path;
    let currentId: string | null = targetNodeId;

    while (currentId !== null) {
      const node: ChatMessageNode | undefined = session.nodes[currentId];
      if (!node) {
        logger.warn("获取节点路径失败：节点不存在", {
          sessionId: session.id,
          nodeId: currentId,
        });
        break;
      }

      // 只添加启用的节点
      if (node.isEnabled !== false) {
        path.push(node);
      }

      currentId = node.parentId;
    }

    return path.reverse();
  };

  /**
   * 获取节点的所有子节点（递归）
   */
  const getAllDescendants = (
    session: ChatSessionDetail,
    nodeId: string
  ): ChatMessageNode[] => {
    const descendants: ChatMessageNode[] = [];
    if (!session.nodes) return descendants;
    const node = session.nodes[nodeId];

    if (!node) return descendants;

    node.childrenIds.forEach((childId) => {
      const childNode = session.nodes![childId];
      if (childNode) {
        descendants.push(childNode);
        descendants.push(...getAllDescendants(session, childId));
      }
    });

    return descendants;
  };

  /**
   * 获取节点的所有祖先节点（递归）
   */
  const getAllAncestors = (
    session: ChatSessionDetail,
    nodeId: string
  ): ChatMessageNode[] => {
    const ancestors: ChatMessageNode[] = [];
    if (!session.nodes) return ancestors;
    let currentId: string | null = nodeId;

    while (currentId !== null) {
      const node: ChatMessageNode | undefined = session.nodes[currentId];
      if (!node) break;

      if (node.parentId) {
        const parent: ChatMessageNode | undefined =
          session.nodes[node.parentId];
        if (parent) {
          ancestors.push(parent);
          currentId = parent.id;
        } else {
          break;
        }
      } else {
        break;
      }
    }

    return ancestors;
  };

  /**
   * 判断两个节点的关系类型
   * @param session - 会话对象
   * @param nodeA - 节点A的ID
   * @param nodeB - 节点B的ID
   * @returns 节点B相对于节点A的关系
   */
  const getNodeRelationship = (
    session: ChatSessionDetail,
    nodeA: string,
    nodeB: string
  ): "ancestor" | "descendant" | "sibling" | "other" => {
    if (!session.nodes) return "other";
    const nodeAObj = session.nodes[nodeA];
    const nodeBObj = session.nodes[nodeB];

    if (!nodeAObj || !nodeBObj) return "other";

    // B 是 A 的祖先
    const ancestors = getAllAncestors(session, nodeA);
    if (ancestors.some((n) => n.id === nodeB)) {
      return "ancestor";
    }

    // B 是 A 的后代
    const descendants = getAllDescendants(session, nodeA);
    if (descendants.some((n) => n.id === nodeB)) {
      return "descendant";
    }

    // B 是 A 的兄弟
    if (nodeAObj.parentId === nodeBObj.parentId && nodeAObj.parentId !== null) {
      return "sibling";
    }

    return "other";
  };

  /**
   * 将某个节点的子节点嫁接到另一个节点
   * 用于非破坏性编辑时转移子树
   */
  const transferChildren = (
    session: ChatSessionDetail,
    fromNodeId: string,
    toNodeId: string
  ): void => {
    if (!session.nodes) return;
    const fromNode = session.nodes[fromNodeId];
    const toNode = session.nodes[toNodeId];

    if (!fromNode || !toNode) {
      logger.warn("嫁接子节点失败：源节点或目标节点不存在", {
        sessionId: session.id,
        fromNodeId,
        toNodeId,
      });
      return;
    }

    // 转移子节点列表
    toNode.childrenIds = [...fromNode.childrenIds];

    // 更新每个子节点的 parentId
    toNode.childrenIds.forEach((childId) => {
      const child = session.nodes![childId];
      if (child) {
        child.parentId = toNode.id;
      }
    });

    // 清空原节点的子节点列表
    fromNode.childrenIds = [];

    logger.debug("子节点嫁接成功", {
      sessionId: session.id,
      fromNodeId,
      toNodeId,
      transferredCount: toNode.childrenIds.length,
    });
  };

  /**
   * 将一个节点及其整个子树重新挂载到另一个父节点下（嫁接功能）
   *
   * 用于会话树图中的拖拽嫁接操作。
   *
   * @param session - 当前会话
   * @param nodeId - 要移动的节点 ID
   * @param newParentId - 新的父节点 ID
   * @returns 操作是否成功
   */
  const reparentSubtree = (
    session: ChatSessionDetail,
    nodeId: string,
    newParentId: string
  ): boolean => {
    if (
      !session.nodes?.[nodeId] ||
      !session.nodes[newParentId] ||
      nodeId === session.rootNodeId
    )
      return false;
    return reparentTreeNode(session, nodeId, newParentId, true);
  };

  /**
   * 将单个节点重新挂载到另一个父节点下（不移动子树）
   * 它的子节点将被其原父节点"收养"
   */
  const reparentNode = (
    session: ChatSessionDetail,
    nodeId: string,
    newParentId: string
  ): boolean => {
    if (
      !session.nodes?.[nodeId] ||
      !session.nodes[newParentId] ||
      nodeId === session.rootNodeId
    )
      return false;
    return reparentTreeNode(session, nodeId, newParentId, false);
  };

  /**
   * 从编辑创建新分支（保存编辑内容为新的兄弟节点）
   * 用于"保存到分支"功能，保留源节点的角色
   *
   * @param session - 当前会话
   * @param sourceNodeId - 源节点 ID（被编辑的节点）
   * @param newContent - 新的内容
   * @param attachments - 可选的附件
   * @returns 创建的新节点，如果失败返回 null
   */
  const createBranchFromEdit = (
    session: ChatSessionDetail,
    sourceNodeId: string,
    newContent: string | ChatMessageNode["content"],
    attachments?: Asset[],
    nodeData?: Partial<ChatMessageNode>
  ): ChatMessageNode | null => {
    if (!session.nodes?.[sourceNodeId]) return null;
    // Vue inputs cross the same pure boundary used by the Bun command handler.
    const plainData = nodeData
      ? JSON.parse(JSON.stringify(nodeData))
      : undefined;
    const plainAttachments = attachments
      ? JSON.parse(JSON.stringify(attachments))
      : undefined;
    return createEditedTreeBranch(
      session,
      sourceNodeId,
      typeof newContent === "string"
        ? newContent
        : newContent.map((part) => ({ ...part })),
      plainAttachments,
      plainData,
      generateNodeId(),
      getLocalISOString()
    );
  };

  return {
    generateNodeId,
    createNode,
    addNodeToSession,
    disableNodeTree,
    createMessagePair,
    createRegenerateBranch,
    createContinuationBranch,
    createBranchFromEdit,
    updateActiveLeaf,
    softDeleteNode,
    hardDeleteNode,
    validateNodeIntegrity,
    getNodePath,
    getAllDescendants,
    getAllAncestors,
    getNodeRelationship,
    transferChildren,
    reparentSubtree,
    reparentNode,
  };
}
