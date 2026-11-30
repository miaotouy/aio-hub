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

import { getMessageText } from "../../../../shared/chat/content";
import type { Ref } from "vue";
import type { ChatSessionDetail } from "../../../../shared/chat/session";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import { completeAndDisposeStreamingMessageSource } from "../../composables/chat/useStreamingMessageSources";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const logger = createModuleLogger("llm-chat/session-runtime");
const errors = createModuleErrorHandler("llm-chat/session-runtime");

function isQueuedMessageNode(node: ChatMessageNode): boolean {
  return (
    node.metadata?.isQueued === true ||
    node.status === "queued" ||
    (node.role === "assistant" && (node.status as string) === "pending")
  );
}

function markQueuedNodesAsStopped(
  detail: ChatSessionDetail,
  backendOwned?: (id: string) => boolean
): number {
  if (!detail.nodes) return 0;

  let count = 0;
  Object.values(detail.nodes).forEach((node) => {
    if (!isQueuedMessageNode(node) || backendOwned?.(node.id)) return;

    node.status = "error";
    if (!node.metadata) node.metadata = {};
    delete node.metadata.isQueued;
    node.metadata.error = "队列已停止";
    count++;
  });

  return count;
}

interface RuntimeState {
  sessionDetailMap: Ref<Map<string, ChatSessionDetail>>;
  currentSessionId: Ref<string | null>;
  abortControllers: Ref<Map<string, AbortController>>;
  generatingNodes: Ref<Set<string>>;
  queuedSessionIds: Ref<Set<string>>;
  queuedSessionAgentIds: Ref<Map<string, string>>;
  backend?: {
    ownsNode(id: string): boolean;
    cancelNode(id: string): Promise<void>;
    cancelSession(id: string): Promise<void>;
  };
  findSessionIdByNodeId: (nodeId: string) => string | null;
}

export function createSessionRuntimeManager(state: RuntimeState) {
  function isNodeGenerating(nodeId: string): boolean {
    if (!state.generatingNodes.value.has(nodeId)) return false;
    const sessionId = state.findSessionIdByNodeId(nodeId);
    const node =
      sessionId && state.sessionDetailMap.value.get(sessionId)?.nodes[nodeId];
    return (
      !!node &&
      (node.status === "generating" ||
        node.status === "waiting" ||
        node.status === "queued")
    );
  }

  function getSessionGeneratingNodeIds(sessionId: string): string[] {
    const detail = state.sessionDetailMap.value.get(sessionId);
    if (!detail?.nodes || state.generatingNodes.value.size === 0) return [];

    return Object.values(detail.nodes)
      .filter((node) => state.generatingNodes.value.has(node.id))
      .map((node) => node.id);
  }

  function isSessionGenerating(sessionId: string): boolean {
    return getSessionGeneratingNodeIds(sessionId).length > 0;
  }

  /** The nearest running node on the reading path owns the composer's stop action. */
  function getPathGenerationNodeId(
    sessionId: string,
    targetNodeId: string | null | undefined
  ): string | undefined {
    if (!targetNodeId || !state.generatingNodes.value.size) return;

    const detail = state.sessionDetailMap.value.get(sessionId);
    if (!detail?.nodes) return;

    let currentId: string | null = targetNodeId;
    while (currentId !== null) {
      if (state.generatingNodes.value.has(currentId)) return currentId;
      currentId = detail.nodes[currentId]?.parentId ?? null;
    }
  }

  function markNodeAsUserAborted(
    nodeId: string,
    detail?: ChatSessionDetail | null
  ): void {
    if (detail?.nodes?.[nodeId]) {
      const node = detail.nodes[nodeId];
      if (getMessageText(node).trim()) {
        node.status = "complete";
      } else {
        node.status = "error";
        if (!node.metadata) node.metadata = {};
        node.metadata.error = "用户手动停止";
      }
      logger.info("已更新手动停止节点的状态", {
        nodeId,
        status: node.status,
        hasContent: !!getMessageText(node).trim(),
      });
    }

    state.abortControllers.value.delete(nodeId);
    state.generatingNodes.value.delete(nodeId);
    completeAndDisposeStreamingMessageSource(nodeId);
  }

  function abortNodeGeneration(nodeId: string): void {
    if (state.backend?.ownsNode(nodeId)) {
      void state.backend.cancelNode(nodeId).catch((error) =>
        errors.handle(error as Error, {
          userMessage: "停止生成失败，请稍后重试",
          showToUser: true,
        })
      );
      return;
    }
    const controller = state.abortControllers.value.get(nodeId);
    if (!controller) return;

    controller.abort();
    const sessionId = state.findSessionIdByNodeId(nodeId);
    const detail = sessionId
      ? state.sessionDetailMap.value.get(sessionId)
      : state.currentSessionId.value
        ? state.sessionDetailMap.value.get(state.currentSessionId.value)
        : null;

    markNodeAsUserAborted(nodeId, detail);
    logger.info("已中止节点生成", { nodeId, sessionId });
  }

  function abortSessionGeneration(sessionId?: string | null): void {
    const targetSessionId = sessionId || state.currentSessionId.value;
    if (!targetSessionId) return;
    void state.backend?.cancelSession(targetSessionId).catch((error) =>
      errors.handle(error as Error, {
        userMessage: "停止会话生成失败，请稍后重试",
        showToUser: true,
      })
    );

    const detail = state.sessionDetailMap.value.get(targetSessionId);
    if (!detail?.nodes) return;

    const nodeIds = getSessionGeneratingNodeIds(targetSessionId);
    if (nodeIds.length === 0) return;

    const cancelledQueuedCount = markQueuedNodesAsStopped(
      detail,
      state.backend?.ownsNode
    );
    state.queuedSessionIds.value.delete(targetSessionId);
    state.queuedSessionAgentIds.value.delete(targetSessionId);
    if (cancelledQueuedCount > 0) {
      logger.info("已停止会话中的排队消息", {
        sessionId: targetSessionId,
        count: cancelledQueuedCount,
      });
    }

    nodeIds.forEach((nodeId) => {
      if (state.backend?.ownsNode(nodeId)) return;
      const controller = state.abortControllers.value.get(nodeId);
      controller?.abort();
      markNodeAsUserAborted(nodeId, detail);
      logger.info("已中止节点生成", { nodeId, sessionId: targetSessionId });
    });

    logger.info("已中止会话消息发送", {
      sessionId: targetSessionId,
      count: nodeIds.length,
    });
  }

  function clearSessionRuntime(sessionId: string): void {
    const detail = state.sessionDetailMap.value.get(sessionId);
    if (detail?.nodes) {
      Object.keys(detail.nodes).forEach((nodeId) => {
        const controller = state.abortControllers.value.get(nodeId);
        controller?.abort();
        state.abortControllers.value.delete(nodeId);
        state.generatingNodes.value.delete(nodeId);
        completeAndDisposeStreamingMessageSource(nodeId);
      });
    }
    state.queuedSessionIds.value.delete(sessionId);
    state.queuedSessionAgentIds.value.delete(sessionId);
  }

  return {
    isNodeGenerating,
    getSessionGeneratingNodeIds,
    isSessionGenerating,
    getPathGenerationNodeId,
    isNodePathGenerating: (
      sessionId: string,
      nodeId: string | null | undefined
    ) => !!getPathGenerationNodeId(sessionId, nodeId),
    abortNodeGeneration,
    abortSessionGeneration,
    clearSessionRuntime,
  };
}
