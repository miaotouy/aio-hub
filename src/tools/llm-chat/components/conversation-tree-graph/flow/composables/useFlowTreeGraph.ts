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

import {
  projectMessageContent,
  summarizeContent,
  type MessageAction,
} from "../../../../../../shared/content-transform";
import {
  getMessageText,
  getMessageReasoning,
} from "../../../../../../shared/chat/content";
import {
  ref,
  shallowRef,
  markRaw,
  nextTick,
  watch,
  onUnmounted,
  type Ref,
  type WatchStopHandle,
} from "vue";
import { usePageActivity } from "@/composables/usePageActivity";
import { useChatSettings } from "../../../../composables/settings/useChatSettings";
import type { ChatSessionDetail } from "../../../../../../shared/chat/session";
import type { ChatMessageNode } from "../../../../../../shared/chat/types/message";
import { useLlmChatStore } from "../../../../stores/llmChatStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useUserProfileStore } from "../../../../stores/userProfileStore";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useModelMetadata } from "@/composables/useModelMetadata";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";

// 导入子 Composables 和工具
import { computed } from "vue";
import { silent, stepsTitle } from "../../../../utils/messageProcesses";
import {
  graphTopology,
  buildGraphNodeDepthMap,
  graphToolFailureCount,
} from "./graphPresentation";
import { useGraphGrouping, graphIdentitySignature } from "./useGraphGrouping";
import * as contentUtils from "./graphContentUtils";
import { useGraphThemePalette } from "./useGraphThemePalette";
import { useGraphShortcuts } from "./useGraphShortcuts";
import { useGraphSubtreeDrag } from "./useGraphSubtreeDrag";
import { useGraphConnectionPreview } from "./useGraphConnectionPreview";
import { useGraphNodeActions } from "./useGraphNodeActions";
import { useGraphD3Simulation, type LayoutMode } from "./useGraphD3Simulation";
import { estimateGraphNodeWidth } from "./graphNodeMetrics";

const logger = createModuleLogger("llm-chat/composables/useFlowTreeGraph");
const errorHandler = createModuleErrorHandler(
  "llm-chat/composables/useFlowTreeGraph"
);

interface DerivedContentCacheEntry {
  role: ChatMessageNode["role"];
  content: string;
  reasoningContent?: string;
  contentPreview: string;
  actions: MessageAction[];
  contentProjection: ReturnType<typeof projectMessageContent>;
  hasThinking: boolean;
  thinkingPreview: string | null;
  nodeWidth: number;
}

export interface GraphRenderContext {
  compressedOwnerById: Map<string, string>;
  activePathSet: Set<string>;
  activeLeafId: string | null;
  nodeDepthMap: Map<string, number>;
  compressedNodeIds: Set<string>;
  nodeRepresentativeMap: Map<string, string>;
  logicalParentMap: Map<string, string>;
}

type NodeDataUpdater = (id: string, data: any) => boolean;
type EdgeUpdate = Pick<any, "animated" | "style">;
type EdgeUpdater = (id: string, update: EdgeUpdate) => boolean;
type NodeAdder = (nodes: any[]) => void;
type EdgeAdder = (edges: any[]) => void;

const EMPTY_ATTACHMENTS = Object.freeze([]) as readonly any[];

function isTokenInfoEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.total === b.total &&
    a.prompt === b.prompt &&
    a.completion === b.completion
  );
}

function isSubtitleInfoEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.profileName === b.profileName &&
    a.profileIcon === b.profileIcon &&
    a.modelName === b.modelName &&
    a.modelIcon === b.modelIcon
  );
}

function isColorInfoEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.background === b.background && a.border === b.border;
}

function isNodeDataEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (!a || !b) return false;

  return (
    !!a.group === !!b.group &&
    a.name === b.name &&
    a.avatar === b.avatar &&
    a.contentPreview === b.contentPreview &&
    (a.actions === b.actions ||
      (a.actions?.length === b.actions?.length &&
        a.actions?.every((action: MessageAction, index: number) => {
          const other = b.actions[index];
          return (
            action.action === other.action &&
            action.label === other.label &&
            action.content === other.content
          );
        }))) &&
    a.isActiveLeaf === b.isActiveLeaf &&
    a.isEnabled === b.isEnabled &&
    a.timestamp === b.timestamp &&
    a.role === b.role &&
    a.status === b.status &&
    a.errorMessage === b.errorMessage &&
    isSubtitleInfoEqual(a.subtitleInfo, b.subtitleInfo) &&
    isColorInfoEqual(a.colors, b.colors) &&
    isTokenInfoEqual(a.tokens, b.tokens) &&
    a.attachments === b.attachments &&
    a.nodeWidth === b.nodeWidth &&
    a._nodeDepth === b._nodeDepth &&
    a.hasThinking === b.hasThinking &&
    a.thinkingPreview === b.thinkingPreview &&
    a.isCompressionNode === b.isCompressionNode &&
    a.isExpanded === b.isExpanded &&
    a.originalMessageCount === b.originalMessageCount &&
    a.originalTokenCount === b.originalTokenCount &&
    a.modelId === b.modelId &&
    a.profileId === b.profileId
  );
}

function getReusableNodeData(previousNode: any, nextData: any): any {
  return isNodeDataEqual(previousNode?.data, nextData)
    ? previousNode.data
    : nextData;
}

function getAttachmentWatchSignature(attachments?: any[]): string {
  if (!attachments?.length) return "";

  return attachments
    .map((asset) => {
      const derived = asset.metadata?.derived
        ? Object.entries(asset.metadata.derived)
            .map(([key, value]: [string, any]) =>
              [
                key,
                value?.path,
                value?.updatedAt,
                value?.provider,
                value?.error,
                value?.warning,
              ].join(":")
            )
            .join(",")
        : "";

      return [
        asset.id,
        asset.uploadingId,
        asset.type,
        asset.mimeType,
        asset.name,
        asset.path,
        asset.thumbnailPath,
        asset.size,
        asset.importStatus,
        asset.importError,
        asset.importPhase,
        asset.importPhaseDetail,
        asset.metadata?.width,
        asset.metadata?.height,
        asset.metadata?.duration,
        asset.metadata?.sha256,
        asset.metadata?.originalSha256,
        derived,
      ].join(":");
    })
    .join("|");
}

function isEdgeStyleEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.stroke === b.stroke && a.strokeWidth === b.strokeWidth;
}

function isEdgeEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.source === b.source &&
    a.target === b.target &&
    a.animated === b.animated &&
    isEdgeStyleEqual(a.style, b.style)
  );
}

function createEdgePresentation(
  palette: any,
  activePathSet: Set<string>,
  sourceId: string,
  targetId: string
): EdgeUpdate {
  const isOnActivePath =
    activePathSet.has(sourceId) && activePathSet.has(targetId);
  return {
    animated: isOnActivePath,
    style: {
      stroke: isOnActivePath
        ? (palette as any).edge.active
        : (palette as any).edge.inactive,
      strokeWidth: isOnActivePath ? 2 : 1,
    },
  };
}

/**
 * Vue Flow 树图主 Composable
 * 整合所有子模块，管理核心节点/边状态及转换逻辑
 */
export function useFlowTreeGraph(
  sessionRef: () => ChatSessionDetail | null,
  contextMenuState: Ref<any>,
  target: Ref<HTMLElement | null>,
  nodeDataUpdater?: NodeDataUpdater,
  edgeUpdater?: EdgeUpdater,
  nodeAdder?: NodeAdder,
  edgeAdder?: EdgeAdder
) {
  const { settings } = useChatSettings();
  const store = useLlmChatStore();
  const agentStore = useAgentStore();
  const userProfileStore = useUserProfileStore();
  const { getProfileById } = useLlmProfiles();
  const { getModelIcon, getDisplayIconPath } = useModelMetadata();

  // 1. 基础状态
  const nodes = shallowRef<any[]>([]);
  const edges = shallowRef<any[]>([]);
  const layoutMode = ref<LayoutMode>("tree");
  const debugMode = ref(false);
  const expandedCompressionIds = shallowRef(new Set<string>());
  const derivedContentCache = new Map<string, DerivedContentCacheEntry>();
  const nodeWatchStops = new Map<string, WatchStopHandle>();
  const dirtyNodeIds = new Set<string>();
  let dirtyFlushScheduled = false;
  let flowNodeById = new Map<string, any>();
  let flowEdgeById = new Map<string, any>();
  let renderContext: GraphRenderContext = {
    activePathSet: new Set(),
    activeLeafId: null,
    nodeDepthMap: new Map(),
    compressedNodeIds: new Set(),
    compressedOwnerById: new Map(),
    nodeRepresentativeMap: new Map(),
    logicalParentMap: new Map(),
  };
  let lastStructureFingerprint = "";
  let renderedSessionId: string | null = null;
  let renderedRootNodeId: string | null = null;
  let layoutRequestVersion = 0;
  const renderedParentById = new Map<string, string | null>();
  const renderedCompressionSignatureById = new Map<string, string>();
  const isPageActive = usePageActivity();

  const groupingEnabled = computed(
    () => settings.value.graphView?.compactGrouping ?? false
  );
  const grouping = useGraphGrouping({
    session: sessionRef,
    nodes,
    edges,
    createData: createNodeData,
    equalData: isNodeDataEqual,
    equalEdge: isEdgeEqual,
    presentEdge: (path, source, target) =>
      createEdgePresentation(palette, path, source, target),
    updateNode: nodeDataUpdater,
    updateEdge: edgeUpdater,
    addNodes: nodeAdder,
    addEdges: edgeAdder,
  });
  const resolveGroupActionTargetId = (id: string) => grouping.resolveTarget(id);
  const resolveGroup = (id: string) => {
    const group = grouping.group(id);
    return {
      headId: group?.headId ?? id,
      tailId: group?.tailId ?? id,
      count: group?.members.length ?? 1,
    };
  };

  // Vue Flow 会把直接新增的元素同步回输入数组，缓存随实际数组更新引用。
  watch(nodes, (nextNodes) => {
    for (const node of nextNodes) {
      if (flowNodeById.has(node.id)) flowNodeById.set(node.id, node);
    }
  });
  watch(edges, (nextEdges) => {
    for (const edge of nextEdges) {
      if (flowEdgeById.has(edge.id)) flowEdgeById.set(edge.id, edge);
    }
  });

  // 2. 初始化子模块
  const { palette, paletteVersion } = useGraphThemePalette();

  useGraphShortcuts(target, store, settings);

  const {
    simulation,
    d3Nodes,
    d3Links,
    initD3Simulation,
    updateNodeDimensions,
    startWaitingForDimensions,
  } = useGraphD3Simulation(
    sessionRef,
    layoutMode,
    debugMode,
    nodes,
    edges,
    isPageActive,
    () => settings.value.graphView?.nodeDensity ?? "comfortable"
  );

  const { handleNodeDragStart, handleNodeDrag, handleNodeDragStop } =
    useGraphSubtreeDrag(
      sessionRef,
      settings,
      simulation,
      layoutMode,
      nodes,
      grouping.groupId
    );

  const {
    connectionPreviewState,
    handleConnectionStart,
    handleConnectionEnd,
    handleNodeMouseEnter,
    handleNodeMouseLeave,
    handleEdgeConnect,
  } = useGraphConnectionPreview(
    sessionRef,
    settings,
    store,
    errorHandler,
    resolveGroup
  );

  const {
    detailPopupState,
    handleNodeContextMenu,
    handleNodeCopy,
    handleNodeToggleEnabled,
    handleNodeDelete,
    handleNodeRegenerate,
    handleNodeCreateBranch,
    handleNodeViewDetail,
    closeDetailPopup,
  } = useGraphNodeActions(sessionRef, contextMenuState, store, errorHandler);

  /**
   * 切换压缩节点的展开/折叠状态
   */
  function toggleCompressionExpanded(nodeId: string) {
    const session = sessionRef();
    const node = session?.nodes?.[nodeId];
    if (!session?.nodes || !node?.metadata?.isCompressionNode) return;

    if (expandedCompressionIds.value.has(nodeId)) {
      expandedCompressionIds.value.delete(nodeId);
    } else {
      expandedCompressionIds.value.add(nodeId);
    }
    if (!isPageActive.value) return;

    if (groupingEnabled.value) {
      updateChart();
      return;
    }
    if (!applyCompressionRenderState(session, new Set([nodeId]))) {
      updateChart();
      return;
    }
    lastStructureFingerprint = getStructureFingerprint(session);
  }

  function applyCompressionRenderState(
    session: ChatSessionDetail,
    changedSummaryIds: Set<string>
  ): boolean {
    if (!session.nodes) return false;
    const nextContext = {
      ...renderContext,
      ...buildCompressionRenderState(session),
    };
    const changedParentIds = new Set<string>();
    for (const id of new Set([
      ...renderContext.nodeRepresentativeMap.keys(),
      ...nextContext.nodeRepresentativeMap.keys(),
    ])) {
      if (
        renderContext.nodeRepresentativeMap.get(id) !==
        nextContext.nodeRepresentativeMap.get(id)
      ) {
        changedParentIds.add(id);
      }
    }

    const changedNodeIds = new Set(changedSummaryIds);
    for (const id of new Set([
      ...renderContext.compressedNodeIds,
      ...nextContext.compressedNodeIds,
    ])) {
      if (
        renderContext.compressedNodeIds.has(id) !==
        nextContext.compressedNodeIds.has(id)
      ) {
        changedNodeIds.add(id);
      }
    }
    const affectedTargetIds = new Set(changedSummaryIds);
    for (const node of Object.values(session.nodes)) {
      if (node.parentId && changedParentIds.has(node.parentId))
        affectedTargetIds.add(node.id);
    }

    const edgesChanged = updateCompressionEdges(
      session,
      affectedTargetIds,
      nextContext
    );
    nextContext.nodeDepthMap = buildGraphNodeDepthMap(
      graphTopology(nodes.value, edges.value)
    );
    for (const [id, depth] of nextContext.nodeDepthMap)
      if (renderContext.nodeDepthMap.get(id) !== depth) changedNodeIds.add(id);
    for (const id of changedNodeIds) {
      const node = session.nodes[id];
      const flowNode = flowNodeById.get(id);
      if (!node || !flowNode) return false;
      const nextData = createNodeData(session, node, nextContext);
      if (isNodeDataEqual(flowNode.data, nextData)) continue;
      if (nodeDataUpdater && !nodeDataUpdater(id, nextData)) return false;
      flowNode.data = nextData;
    }

    renderContext = nextContext;
    if (edgesChanged) initD3Simulation();
    return true;
  }

  /**
   * 计算会话的拓扑结构指纹
   */
  function getStructureFingerprint(session: ChatSessionDetail): string {
    if (!session.nodes) return `${session.id}:${session.rootNodeId}:not-loaded`;
    const topology = Object.values(session.nodes)
      .map(
        (n) =>
          `${n.id}:${n.parentId || ""}:${getCompressionStructureSignature(n)}:${groupingEnabled.value ? graphIdentitySignature(n) : ""}`
      )
      .sort()
      .join("|");
    const expanded = Array.from(expandedCompressionIds.value).sort().join(",");
    return `${session.id}:${session.rootNodeId}:${topology}|${expanded}|${groupingEnabled.value}`;
  }

  function buildActivePathSet(session: ChatSessionDetail): Set<string> {
    const activePath = new Set<string>();
    if (!session.nodes || !session.activeLeafId) return activePath;

    let currentId: string | null = session.activeLeafId;
    while (currentId) {
      activePath.add(currentId);
      const node: ChatMessageNode | undefined = session.nodes[currentId];
      if (!node) break;
      currentId = node.parentId;
    }

    return activePath;
  }

  function buildCompressionRenderState(
    session: ChatSessionDetail
  ): Pick<
    GraphRenderContext,
    | "compressedNodeIds"
    | "compressedOwnerById"
    | "nodeRepresentativeMap"
    | "logicalParentMap"
  > {
    const compressedNodeIds = new Set<string>();
    const compressedOwnerById = new Map<string, string>();
    const nodeRepresentativeMap = new Map<string, string>();
    const logicalParentMap = new Map<string, string>();

    if (!session.nodes) {
      return {
        compressedNodeIds,
        compressedOwnerById,
        nodeRepresentativeMap,
        logicalParentMap,
      };
    }

    Object.values(session.nodes).forEach((node) => {
      if (!node.metadata?.isCompressionNode || node.isEnabled === false) return;

      const compressedIds = node.metadata.compressedNodeIds || [];
      if (compressedIds.length === 0) return;

      const isExpanded = expandedCompressionIds.value.has(node.id);
      compressedIds.forEach((id) => {
        compressedNodeIds.add(id);
        compressedOwnerById.set(id, node.id);
      });
      if (!isExpanded) {
        compressedIds.forEach((id) => nodeRepresentativeMap.set(id, node.id));
      }

      const firstNode = session.nodes![compressedIds[0]];
      if (firstNode?.parentId) {
        logicalParentMap.set(node.id, firstNode.parentId);
      }
    });

    return {
      compressedNodeIds,
      compressedOwnerById,
      nodeRepresentativeMap,
      logicalParentMap,
    };
  }

  function getDerivedContent(node: ChatMessageNode): DerivedContentCacheEntry {
    const content = getMessageText(node) || "";
    const reasoningContent = getMessageReasoning(node);
    const cached = derivedContentCache.get(node.id);
    if (
      cached &&
      cached.role === node.role &&
      cached.content === content &&
      cached.reasoningContent === reasoningContent
    ) {
      return cached;
    }

    // 卡片宽度由正文体量决定，预览预算同步放大，让宽卡片的行宽实际用得上。
    const nodeWidth = estimateGraphNodeWidth(content.length, node.role);
    const projected =
      cached?.content === content && cached.role === node.role
        ? cached.contentProjection
        : projectMessageContent(content, Math.round(nodeWidth * 0.6));
    const entry: DerivedContentCacheEntry = {
      role: node.role,
      content,
      reasoningContent,
      contentPreview: projected.preview,
      actions: markRaw(projected.actions),
      contentProjection: markRaw(projected),
      hasThinking: !!reasoningContent || projected.hasThinking,
      thinkingPreview: reasoningContent
        ? summarizeContent(reasoningContent, 60, true)
        : projected.thinkingPreview,
      nodeWidth,
    };
    derivedContentCache.set(node.id, entry);
    return entry;
  }

  /**
   * 根据节点状态计算颜色
   * 卡片表面保持中性，角色色由顶部强调条承担，边框只表达分支与可用状态。
   */
  function getNodeColor(
    node: ChatMessageNode,
    activePathSet: Set<string>,
    isCompressed: boolean = false
  ): { background: string; border: string } {
    const neutral = (palette as any).neutral;
    const isOnActivePath = activePathSet.has(node.id);
    const isEnabled = node.isEnabled !== false && !isCompressed;

    if (!isEnabled) {
      return {
        background: neutral.surfaceMuted,
        border: neutral.borderLight,
      };
    }

    return isOnActivePath
      ? { background: neutral.surface, border: neutral.border }
      : { background: neutral.surfaceMuted, border: neutral.borderLight };
  }

  function createNodeData(
    session: ChatSessionDetail,
    node: ChatMessageNode,
    context: GraphRenderContext
  ): any {
    const isCompressed = context.compressedNodeIds.has(node.id);
    const isActiveLeaf = node.id === session.activeLeafId;
    const isEnabled = node.isEnabled !== false && !isCompressed;
    const colors = getNodeColor(node, context.activePathSet, isCompressed);
    const roleDisplay = contentUtils.getRoleDisplay(
      node,
      userProfileStore,
      agentStore
    );
    const derivedContent = getDerivedContent(node);
    const subtitleInfo = contentUtils.getSubtitleInfo(
      node,
      agentStore,
      getProfileById,
      getModelIcon,
      getDisplayIconPath
    );
    const attachments = node.attachments || EMPTY_ATTACHMENTS;
    const isCompressionNode = !!node.metadata?.isCompressionNode;
    const isExpanded = expandedCompressionIds.value.has(node.id);

    let tokens = null;
    if (node.metadata?.usage) {
      tokens = {
        total: node.metadata.usage.totalTokens,
        prompt: node.metadata.usage.promptTokens,
        completion: node.metadata.usage.completionTokens,
      };
    } else if (node.metadata?.contentTokens) {
      tokens = { total: node.metadata.contentTokens };
    }

    const agent = node.metadata?.agentId
      ? agentStore.getAgentById(node.metadata.agentId)
      : null;

    return {
      name: roleDisplay.name,
      avatar: roleDisplay.icon,
      contentPreview: derivedContent.contentPreview,
      actions: derivedContent.actions,
      isActiveLeaf,
      isEnabled,
      timestamp: node.timestamp || "",
      role: node.role,
      status: node.status,
      errorMessage: node.metadata?.error,
      subtitleInfo,
      colors,
      tokens,
      attachments,
      nodeWidth: derivedContent.nodeWidth,
      _nodeDepth: context.nodeDepthMap.get(node.id) || 0,
      hasThinking: derivedContent.hasThinking,
      thinkingPreview: derivedContent.thinkingPreview,
      isCompressionNode,
      isExpanded,
      originalMessageCount: node.metadata?.originalMessageCount,
      originalTokenCount: node.metadata?.originalTokenCount,
      modelId: node.metadata?.modelId || agent?.modelId,
      profileId: node.metadata?.profileId || agent?.profileId,
    };
  }

  function getNodeContentWatchSources(nodeId: string): Array<() => unknown> {
    const getNode = () => sessionRef()?.nodes?.[nodeId];

    return [
      () => getNode()?.content,
      () => getNode() && getMessageText(getNode()!),
      () => getNode() && graphIdentitySignature(getNode()!),
      () =>
        getNode() &&
        JSON.stringify([silent(getNode()!), stepsTitle([getNode()!])]),
      () => getNode() && graphToolFailureCount([getNode()!]),
      () => JSON.stringify(getNode()?.metadata?.usage),
      () => getNode()?.metadata?.tokensPerSecond,
      () => getNode()?.metadata?.requestStartTime,
      () => getNode()?.metadata?.requestEndTime,
      () => getNode()?.metadata?.firstTokenTime,
      () => getNode()?.metadata?.errorDetail,
      () => getNode() && getMessageReasoning(getNode()!),
      () => getNode()?.role,
      () => getNode()?.status,
      () => getNode()?.isEnabled,
      () => getNode()?.timestamp,
      () => getAttachmentWatchSignature(getNode()?.attachments),
      () => getNode()?.metadata?.error,
      () => getNode()?.metadata?.agentId,
      () => getNode()?.metadata?.agentName,
      () => getNode()?.metadata?.agentIcon,
      () => getNode()?.metadata?.profileId,
      () => getNode()?.metadata?.modelId,
      () => getNode()?.metadata?.modelName,
      () => getNode()?.metadata?.modelIcon,
      () => getNode()?.metadata?.userProfileId,
      () => getNode()?.metadata?.userProfileName,
      () => getNode()?.metadata?.userProfileIcon,
      () => getNode()?.metadata?.contentTokens,
      () => getNode()?.metadata?.usage?.totalTokens,
      () => getNode()?.metadata?.usage?.promptTokens,
      () => getNode()?.metadata?.usage?.completionTokens,
      () => getNode()?.metadata?.originalMessageCount,
      () => getNode()?.metadata?.originalTokenCount,
      () => getNode()?.metadata?.toolCalls?.[0]?.toolName,
      () => getNode()?.metadata?.toolCall?.toolName,
    ];
  }

  function syncNodeContentWatchers(session: ChatSessionDetail | null): void {
    const nodeIds = new Set(session?.nodes ? Object.keys(session.nodes) : []);

    for (const [nodeId, stop] of nodeWatchStops) {
      if (nodeIds.has(nodeId)) continue;
      stop();
      nodeWatchStops.delete(nodeId);
    }

    for (const nodeId of nodeIds) {
      if (nodeWatchStops.has(nodeId)) continue;

      let identity = graphIdentitySignature(session!.nodes![nodeId]);
      const stop = watch(getNodeContentWatchSources(nodeId), () => {
        const node = sessionRef()?.nodes?.[nodeId];
        if (!node) return;
        const nextIdentity = graphIdentitySignature(node);
        if (groupingEnabled.value && identity !== nextIdentity) {
          identity = nextIdentity;
          updateChart();
          return;
        }
        identity = nextIdentity;
        scheduleNodeDataFlush(nodeId);
      });
      nodeWatchStops.set(nodeId, stop);
    }
  }

  function scheduleNodeDataFlush(nodeId: string): void {
    if (!isPageActive.value) return;

    dirtyNodeIds.add(nodeId);
    if (dirtyFlushScheduled) return;

    dirtyFlushScheduled = true;
    queueMicrotask(() => {
      dirtyFlushScheduled = false;
      flushDirtyNodeData();
    });
  }

  function flushDirtyNodeData(): void {
    if (dirtyNodeIds.size === 0 || !isPageActive.value) return;

    const session = sessionRef();
    if (!session?.nodes) {
      dirtyNodeIds.clear();
      return;
    }

    const pendingIds = Array.from(dirtyNodeIds);
    dirtyNodeIds.clear();
    if (groupingEnabled.value) {
      grouping.refreshMembers(pendingIds, session);
      return;
    }

    for (const nodeId of pendingIds) {
      const node = session.nodes[nodeId];
      const flowNode = flowNodeById.get(nodeId);
      if (!node || !flowNode) continue;

      const nextData = createNodeData(session, node, renderContext);
      if (isNodeDataEqual(flowNode.data, nextData)) continue;

      if (nodeDataUpdater && !nodeDataUpdater(nodeId, nextData)) {
        dirtyNodeIds.add(nodeId);
        updateChart();
        return;
      }

      flowNode.data = nextData;
    }
  }

  function getCompressionStructureSignature(node: ChatMessageNode): string {
    const metadata = node.metadata;
    return [
      metadata?.isCompressionNode ? "1" : "0",
      metadata?.isCompressionNode ? (node.isEnabled !== false ? "1" : "0") : "",
      metadata?.compressedNodeIds?.join(",") ?? "",
    ].join("|");
  }

  function rememberRenderedStructure(session: ChatSessionDetail): void {
    renderedSessionId = session.id;
    renderedRootNodeId = session.rootNodeId;
    renderedParentById.clear();
    renderedCompressionSignatureById.clear();
    if (!session.nodes) return;

    for (const node of Object.values(session.nodes)) {
      renderedParentById.set(node.id, node.parentId);
      renderedCompressionSignatureById.set(
        node.id,
        getCompressionStructureSignature(node)
      );
    }
  }

  /**
   * 纯追加节点只提交新增元素。删除、改父级或压缩成员变化仍交给全图对账。
   */
  function tryAppendNodes(
    session: ChatSessionDetail,
    currentFingerprint: string
  ): boolean {
    if (
      !session.nodes ||
      !nodeAdder ||
      !edgeAdder ||
      renderedSessionId !== session.id ||
      renderedRootNodeId !== session.rootNodeId ||
      nodes.value.length === 0
    ) {
      return false;
    }

    const currentNodeIds = new Set(Object.keys(session.nodes));
    const previousNodeIds = new Set(renderedParentById.keys());
    if (currentNodeIds.size <= previousNodeIds.size) return false;

    for (const nodeId of previousNodeIds) {
      if (!currentNodeIds.has(nodeId)) return false;
    }

    const addedNodeIds = new Set<string>();
    for (const nodeId of currentNodeIds) {
      if (!previousNodeIds.has(nodeId)) addedNodeIds.add(nodeId);
    }

    for (const nodeId of previousNodeIds) {
      const node = session.nodes[nodeId];
      if (!node) return false;
      if (node.parentId !== renderedParentById.get(nodeId)) return false;
      // 补回历史中缺失的父节点会影响已有节点的深度和连边。
      if (node.parentId && addedNodeIds.has(node.parentId)) return false;
      if (
        getCompressionStructureSignature(node) !==
        renderedCompressionSignatureById.get(nodeId)
      ) {
        return false;
      }
    }

    for (const nodeId of addedNodeIds) {
      if (session.nodes[nodeId]?.metadata?.isCompressionNode) return false;
      if (renderContext.compressedNodeIds.has(nodeId)) return false;
    }

    const activePathSet = buildActivePathSet(session);
    const nodeDepthMap = new Map(renderContext.nodeDepthMap);
    const resolvingDepths = new Set<string>();
    const resolveDepth = (nodeId: string): number => {
      if (nodeDepthMap.has(nodeId)) return nodeDepthMap.get(nodeId)!;
      if (resolvingDepths.has(nodeId)) return 0;
      resolvingDepths.add(nodeId);

      const rawParent = session.nodes?.[nodeId]?.parentId;
      const parentId = rawParent
        ? (renderContext.nodeRepresentativeMap.get(rawParent) ?? rawParent)
        : null;
      const depth = parentId ? resolveDepth(parentId) + 1 : 0;
      nodeDepthMap.set(nodeId, depth);
      resolvingDepths.delete(nodeId);
      return depth;
    };

    for (const nodeId of addedNodeIds) resolveDepth(nodeId);

    const nextContext: GraphRenderContext = {
      ...renderContext,
      activePathSet,
      activeLeafId: session.activeLeafId,
      nodeDepthMap,
    };

    const changedNodeIds = new Set<string>();
    if (renderContext.activeLeafId !== nextContext.activeLeafId) {
      if (renderContext.activeLeafId) {
        changedNodeIds.add(renderContext.activeLeafId);
      }
      if (
        nextContext.activeLeafId &&
        previousNodeIds.has(nextContext.activeLeafId)
      ) {
        changedNodeIds.add(nextContext.activeLeafId);
      }
    }
    for (const nodeId of previousNodeIds) {
      const wasActive = renderContext.activePathSet.has(nodeId);
      const isActive = nextContext.activePathSet.has(nodeId);
      if (wasActive !== isActive) changedNodeIds.add(nodeId);
    }

    for (const nodeId of changedNodeIds) {
      const node = session.nodes[nodeId];
      const flowNode = flowNodeById.get(nodeId);
      if (!node || !flowNode) return false;

      const nextData = createNodeData(session, node, nextContext);
      if (isNodeDataEqual(flowNode.data, nextData)) continue;
      if (!nodeDataUpdater || !nodeDataUpdater(nodeId, nextData)) return false;
      flowNode.data = nextData;
    }

    for (const edge of flowEdgeById.values()) {
      if (
        !changedNodeIds.has(edge.source) &&
        !changedNodeIds.has(edge.target)
      ) {
        continue;
      }

      const nextPresentation = createEdgePresentation(
        palette,
        nextContext.activePathSet,
        edge.source,
        edge.target
      );
      if (
        edge.animated === nextPresentation.animated &&
        isEdgeStyleEqual(edge.style, nextPresentation.style)
      ) {
        continue;
      }

      if (!edgeUpdater || !edgeUpdater(edge.id, nextPresentation)) return false;
      edge.animated = nextPresentation.animated;
      edge.style = nextPresentation.style;
    }

    const nextNodeById = new Map(flowNodeById);
    const addedFlowNodes: any[] = [];
    const orderedAddedNodeIds = Array.from(addedNodeIds).sort(
      (a, b) => (nodeDepthMap.get(a) ?? 0) - (nodeDepthMap.get(b) ?? 0)
    );
    for (const nodeId of orderedAddedNodeIds) {
      const node = session.nodes[nodeId];
      if (!node) continue;

      let positioningParentId = node.parentId;
      if (positioningParentId) {
        positioningParentId =
          nextContext.nodeRepresentativeMap.get(positioningParentId) ??
          positioningParentId;
      }
      const parentNode = positioningParentId
        ? nextNodeById.get(positioningParentId)
        : null;
      const position = parentNode
        ? {
            x: parentNode.position.x,
            y: parentNode.position.y + 240,
          }
        : { x: 0, y: 0 };
      const nextNode = {
        id: node.id,
        type: "custom",
        position,
        data: createNodeData(session, node, nextContext),
      };
      addedFlowNodes.push(nextNode);
      nextNodeById.set(node.id, nextNode);
    }

    nodeAdder(addedFlowNodes);
    for (const node of addedFlowNodes) {
      flowNodeById.set(node.id, node);
      const sessionNode = session.nodes[node.id];
      renderedParentById.set(node.id, sessionNode.parentId);
      renderedCompressionSignatureById.set(
        node.id,
        getCompressionStructureSignature(sessionNode)
      );
    }

    const visibleNodeIds = new Set(nextNodeById.keys());
    const addedEdges: any[] = [];
    for (const targetId of addedNodeIds) {
      const nextEdge = createFlowEdgeForTarget(
        session,
        targetId,
        nextContext,
        visibleNodeIds
      );
      if (!nextEdge || flowEdgeById.has(nextEdge.id)) continue;
      addedEdges.push(nextEdge);
    }
    if (addedEdges.length > 0) {
      edgeAdder(addedEdges);
      for (const edge of addedEdges) flowEdgeById.set(edge.id, edge);
    }

    renderContext = nextContext;
    lastStructureFingerprint = currentFingerprint;
    syncNodeContentWatchers(session);
    // 等 Vue Flow 把新增节点回写后再布局；重做时尺寸缓存可能直接命中。
    const requestVersion = ++layoutRequestVersion;
    void nextTick(() => {
      if (
        requestVersion !== layoutRequestVersion ||
        renderedSessionId !== session.id
      )
        return;
      startWaitingForDimensions(nodes.value);
    });
    return true;
  }

  function tryUpdateCompressionStructure(
    session: ChatSessionDetail,
    currentFingerprint: string
  ): boolean {
    if (
      !session.nodes ||
      renderedSessionId !== session.id ||
      renderedRootNodeId !== session.rootNodeId ||
      Object.keys(session.nodes).length !== renderedParentById.size
    )
      return false;

    const changedSummaryIds = new Set<string>();
    for (const node of Object.values(session.nodes)) {
      if (
        !renderedParentById.has(node.id) ||
        node.parentId !== renderedParentById.get(node.id)
      )
        return false;
      if (
        getCompressionStructureSignature(node) !==
        renderedCompressionSignatureById.get(node.id)
      ) {
        changedSummaryIds.add(node.id);
      }
    }
    if (changedSummaryIds.size === 0) return false;
    if (!applyCompressionRenderState(session, changedSummaryIds)) return false;
    lastStructureFingerprint = currentFingerprint;
    rememberRenderedStructure(session);
    return true;
  }

  function areSetsEqual(a: Set<string>, b: Set<string>): boolean {
    if (a.size !== b.size) return false;
    for (const id of a) {
      if (!b.has(id)) return false;
    }
    return true;
  }

  /**
   * 活动分支变化时，只刷新路径成员、叶标记和相邻边。
   */
  function updateActivePath(): void {
    if (!isPageActive.value || nodes.value.length === 0) return;

    const session = sessionRef();
    if (!session?.nodes) return;

    const nextActivePathSet = buildActivePathSet(session);
    if (groupingEnabled.value) {
      const nextContext = {
        ...renderContext,
        activePathSet: nextActivePathSet,
        activeLeafId: session.activeLeafId,
      };
      grouping.updateActive(session, nextContext);
      renderContext = nextContext;
      return;
    }
    if (areSetsEqual(renderContext.activePathSet, nextActivePathSet)) return;

    const changedNodeIds = new Set<string>();
    if (renderContext.activeLeafId !== session.activeLeafId) {
      if (renderContext.activeLeafId) {
        changedNodeIds.add(renderContext.activeLeafId);
      }
      if (session.activeLeafId) changedNodeIds.add(session.activeLeafId);
    }
    for (const id of renderContext.activePathSet) {
      if (!nextActivePathSet.has(id)) changedNodeIds.add(id);
    }
    for (const id of nextActivePathSet) {
      if (!renderContext.activePathSet.has(id)) changedNodeIds.add(id);
    }

    const nextContext = {
      ...renderContext,
      activePathSet: nextActivePathSet,
      activeLeafId: session.activeLeafId,
    };

    for (const nodeId of changedNodeIds) {
      const node = session.nodes[nodeId];
      const flowNode = flowNodeById.get(nodeId);
      if (!node || !flowNode) {
        updateChart();
        return;
      }

      const nextData = createNodeData(session, node, nextContext);
      if (isNodeDataEqual(flowNode.data, nextData)) continue;
      if (nodeDataUpdater && !nodeDataUpdater(nodeId, nextData)) {
        updateChart();
        return;
      }
      flowNode.data = nextData;
    }

    for (const edge of flowEdgeById.values()) {
      if (
        !changedNodeIds.has(edge.source) &&
        !changedNodeIds.has(edge.target)
      ) {
        continue;
      }

      const nextPresentation = createEdgePresentation(
        palette,
        nextActivePathSet,
        edge.source,
        edge.target
      );
      if (
        edge.animated === nextPresentation.animated &&
        isEdgeStyleEqual(edge.style, nextPresentation.style)
      ) {
        continue;
      }

      if (edgeUpdater && !edgeUpdater(edge.id, nextPresentation)) {
        updateChart();
        return;
      }
      edge.animated = nextPresentation.animated;
      edge.style = nextPresentation.style;
    }

    renderContext = nextContext;
  }

  function createFlowEdgeForTarget(
    session: ChatSessionDetail,
    targetId: string,
    context: GraphRenderContext,
    visibleNodeIds: Set<string>
  ): any | null {
    const node = session.nodes?.[targetId];
    if (!node) return null;

    let sourceId = node.parentId;
    if (
      node.metadata?.isCompressionNode &&
      !expandedCompressionIds.value.has(node.id) &&
      context.logicalParentMap.has(node.id)
    ) {
      sourceId = context.logicalParentMap.get(node.id) ?? null;
    }
    if (sourceId) {
      sourceId = context.nodeRepresentativeMap.get(sourceId) ?? sourceId;
    }
    if (!sourceId || !visibleNodeIds.has(sourceId)) return null;

    return {
      id: `${sourceId}-${targetId}`,
      source: sourceId,
      target: targetId,
      ...createEdgePresentation(
        palette,
        context.activePathSet,
        sourceId,
        targetId
      ),
    };
  }

  function updateCompressionEdges(
    session: ChatSessionDetail,
    affectedTargetIds: Set<string>,
    context: GraphRenderContext
  ): boolean {
    const visibleNodeIds = new Set(flowNodeById.keys());
    const nextEdgeByTarget = new Map<string, any>();
    for (const targetId of affectedTargetIds) {
      const nextEdge = createFlowEdgeForTarget(
        session,
        targetId,
        context,
        visibleNodeIds
      );
      if (nextEdge) nextEdgeByTarget.set(targetId, nextEdge);
    }

    const seenTargetIds = new Set<string>();
    let changed = false;
    const nextEdges: any[] = [];
    for (const edge of edges.value) {
      if (!affectedTargetIds.has(edge.target)) {
        nextEdges.push(edge);
        continue;
      }

      seenTargetIds.add(edge.target);
      const nextEdge = nextEdgeByTarget.get(edge.target);
      if (!nextEdge) {
        changed = true;
        continue;
      }

      const effectiveEdge = isEdgeEqual(edge, nextEdge) ? edge : nextEdge;
      if (effectiveEdge !== edge) changed = true;
      nextEdges.push(effectiveEdge);
    }

    for (const [targetId, edge] of nextEdgeByTarget) {
      if (seenTargetIds.has(targetId)) continue;
      nextEdges.push(edge);
      changed = true;
    }

    if (!changed) return false;

    edges.value = nextEdges;
    flowEdgeById = new Map(nextEdges.map((edge) => [edge.id, edge]));
    return true;
  }

  /**
   * 初始化或更新图表数据
   */
  function updateChart(forceResetPosition: boolean = false): void {
    if (!isPageActive.value) return;
    const session = sessionRef();
    if (!session) {
      syncNodeContentWatchers(null);
      dirtyNodeIds.clear();
      flowNodeById = new Map();
      flowEdgeById = new Map();
      renderContext = {
        activePathSet: new Set(),
        activeLeafId: null,
        nodeDepthMap: new Map(),
        compressedNodeIds: new Set(),
        compressedOwnerById: new Map(),
        nodeRepresentativeMap: new Map(),
        logicalParentMap: new Map(),
      };
      grouping.clear();
      nodes.value = [];
      edges.value = [];
      lastStructureFingerprint = "";
      renderedSessionId = null;
      renderedRootNodeId = null;
      renderedParentById.clear();
      renderedCompressionSignatureById.clear();
      return;
    }

    const currentFingerprint = getStructureFingerprint(session);
    if (groupingEnabled.value) {
      const nextContext: GraphRenderContext = {
        activePathSet: buildActivePathSet(session),
        activeLeafId: session.activeLeafId,
        nodeDepthMap: new Map(),
        ...buildCompressionRenderState(session),
      };
      const previousNodeCount = grouping.size();
      const canAppend =
        !forceResetPosition &&
        renderedSessionId === session.id &&
        renderedRootNodeId === session.rootNodeId &&
        [...renderedCompressionSignatureById].every(
          ([id, signature]) =>
            session.nodes?.[id] &&
            getCompressionStructureSignature(session.nodes[id]) === signature
        );
      const appended =
        canAppend && grouping.append(session, nextContext, renderedParentById);
      const changed = appended
        ? grouping.size() !== previousNodeCount
        : grouping.update(session, nextContext, forceResetPosition);
      renderContext = nextContext;
      lastStructureFingerprint = currentFingerprint;
      rememberRenderedStructure(session);
      syncNodeContentWatchers(session);
      if (changed) {
        const requestVersion = ++layoutRequestVersion;
        void nextTick(() => {
          if (requestVersion === layoutRequestVersion)
            startWaitingForDimensions(nodes.value, forceResetPosition);
        });
      }
      return;
    }
    grouping.clear();
    const isStructureChanged =
      forceResetPosition || currentFingerprint !== lastStructureFingerprint;

    if (!forceResetPosition && isStructureChanged) {
      if (tryAppendNodes(session, currentFingerprint)) return;
      if (tryUpdateCompressionStructure(session, currentFingerprint)) return;
    }

    const previousNodesMap = new Map<string, any>();
    const previousEdgesMap = new Map<string, any>();
    if (!forceResetPosition) {
      for (const n of nodes.value) {
        previousNodesMap.set(n.id, n);
      }
      for (const edge of edges.value) {
        previousEdgesMap.set(edge.id, edge);
      }
    }

    const activePathSet = buildActivePathSet(session);
    const nodeDepthMap = new Map<string, number>();

    const compressionState = buildCompressionRenderState(session);

    renderContext = {
      activePathSet,
      activeLeafId: session.activeLeafId,
      nodeDepthMap,
      ...compressionState,
    };

    const getVisibleParentId = (originalParentId: string): string | null => {
      let effectiveParentId = originalParentId;
      // 这里简化处理，目前不考虑多层嵌套压缩
      const rep = renderContext.nodeRepresentativeMap.get(effectiveParentId);
      if (rep) effectiveParentId = rep;
      return effectiveParentId;
    };

    // 转换节点
    const flowNodes: any[] = [];
    if (session.nodes) {
      Object.values(session.nodes).forEach((node) => {
        const isCompressionNode = !!node.metadata?.isCompressionNode;
        const isExpanded = expandedCompressionIds.value.has(node.id);

        let positioningParentId = node.parentId;
        if (
          isCompressionNode &&
          !isExpanded &&
          renderContext.logicalParentMap.has(node.id)
        ) {
          positioningParentId = renderContext.logicalParentMap.get(node.id)!;
        }
        if (positioningParentId) {
          const visibleParent = getVisibleParentId(positioningParentId);
          if (visibleParent) positioningParentId = visibleParent;
        }

        const previousNode = previousNodesMap.get(node.id);
        let initialPosition;

        if (previousNode) {
          initialPosition = { ...previousNode.position };
        } else if (positioningParentId && !forceResetPosition) {
          const parentNode = previousNodesMap.get(positioningParentId);
          if (parentNode) {
            initialPosition = {
              x: parentNode.position.x,
              y: parentNode.position.y + 240,
            };
          } else {
            initialPosition = { x: 0, y: 0 };
          }
        } else {
          initialPosition = { x: 0, y: 0 };
        }

        const nextData = createNodeData(session, node, renderContext);
        const data = getReusableNodeData(previousNode, nextData);
        const nextFlowNode = {
          id: node.id,
          type: "custom",
          position: initialPosition,
          data,
        };

        if (
          previousNode &&
          previousNode.type === nextFlowNode.type &&
          previousNode.position?.x === nextFlowNode.position.x &&
          previousNode.position?.y === nextFlowNode.position.y &&
          previousNode.data === data
        ) {
          flowNodes.push(previousNode);
        } else {
          flowNodes.push({ ...previousNode, ...nextFlowNode });
        }
      });
    }

    // 转换边
    const flowEdges: any[] = [];
    const flowNodeIds = new Set(flowNodes.map((node) => node.id));
    const seenNodeIds = new Set(flowNodeIds);
    for (const cachedNodeId of derivedContentCache.keys()) {
      if (!seenNodeIds.has(cachedNodeId)) {
        derivedContentCache.delete(cachedNodeId);
      }
    }

    flowNodes.forEach((targetNode) => {
      const nextEdge = createFlowEdgeForTarget(
        session,
        targetNode.id,
        renderContext,
        flowNodeIds
      );
      if (!nextEdge) return;
      const previousEdge = previousEdgesMap.get(nextEdge.id);
      flowEdges.push(
        isEdgeEqual(previousEdge, nextEdge) ? previousEdge : nextEdge
      );
    });

    const visibleDepths = buildGraphNodeDepthMap(
      graphTopology(flowNodes, flowEdges)
    );
    renderContext.nodeDepthMap = visibleDepths;
    for (const node of flowNodes) {
      const depth = visibleDepths.get(node.id) ?? 0;
      if (node.data._nodeDepth !== depth)
        node.data = { ...node.data, _nodeDepth: depth };
    }
    const edgesChanged =
      flowEdges.length !== edges.value.length ||
      flowEdges.some((edge, index) => edge !== edges.value[index]);

    if (!isStructureChanged && nodes.value.length > 0) {
      let dataUpdatesSucceeded = true;

      for (const nextNode of flowNodes) {
        const currentNode = flowNodeById.get(nextNode.id);
        if (!currentNode) {
          dataUpdatesSucceeded = false;
          break;
        }

        if (currentNode.data === nextNode.data) continue;
        if (nodeDataUpdater && !nodeDataUpdater(nextNode.id, nextNode.data)) {
          dataUpdatesSucceeded = false;
          break;
        }
        currentNode.data = nextNode.data;
      }

      if (dataUpdatesSucceeded) {
        if (edgesChanged) {
          edges.value = flowEdges;
          flowEdgeById = new Map(flowEdges.map((edge) => [edge.id, edge]));
        }
        syncNodeContentWatchers(session);
        return;
      }

      nodes.value = flowNodes;
      edges.value = flowEdges;
      flowNodeById = new Map(flowNodes.map((node) => [node.id, node]));
      flowEdgeById = new Map(flowEdges.map((edge) => [edge.id, edge]));
      syncNodeContentWatchers(session);
      return;
    }

    lastStructureFingerprint = currentFingerprint;
    nodes.value = flowNodes;
    edges.value = flowEdges;
    flowNodeById = new Map(flowNodes.map((node) => [node.id, node]));
    flowEdgeById = new Map(flowEdges.map((edge) => [edge.id, edge]));
    rememberRenderedStructure(session);

    layoutRequestVersion++;
    startWaitingForDimensions(flowNodes, forceResetPosition);
    syncNodeContentWatchers(session);
  }

  function getGraphStructureWatchSource(): unknown[] {
    const session = sessionRef();
    if (!session) return [null];

    const nodeEntries = session.nodes
      ? Object.values(session.nodes).sort((a, b) => a.id.localeCompare(b.id))
      : [];
    const parts: unknown[] = [
      session.id,
      session.rootNodeId,
      nodeEntries.length,
    ];

    for (const node of nodeEntries) {
      parts.push(
        node.id,
        node.parentId,
        node.metadata?.isCompressionNode,
        node.metadata?.isCompressionNode ? node.isEnabled : undefined,
        node.metadata?.compressedNodeIds?.join(",")
      );
    }

    return parts;
  }

  watch(groupingEnabled, () => updateChart());

  watch(getGraphStructureWatchSource, () => {
    updateChart();
  });

  watch(
    () => sessionRef()?.activeLeafId,
    () => updateActivePath()
  );

  /**
   * 切换布局模式
   */
  function switchLayoutMode(mode: LayoutMode): void {
    if (layoutMode.value === mode) return;
    layoutMode.value = mode;
    initD3Simulation();
  }

  /**
   * 切换调试模式
   */
  function toggleDebugMode(): void {
    debugMode.value = !debugMode.value;
    if (debugMode.value && simulation.value) {
      d3Nodes.value = [...simulation.value.nodes()];
    }
  }

  /**
   * 重置布局
   */
  function resetLayout(): void {
    updateChart(true);
  }

  /**
   * 清理资源
   */
  function destroy(): void {
    for (const stop of nodeWatchStops.values()) stop();
    nodeWatchStops.clear();
    grouping.clear();
    dirtyNodeIds.clear();
    dirtyFlushScheduled = false;
    layoutRequestVersion++;
    renderedSessionId = null;
    renderedParentById.clear();
    renderedCompressionSignatureById.clear();

    if (simulation.value) {
      simulation.value.stop();
      simulation.value = null;
    }
    logger.info("Vue Flow 树图已销毁");
  }

  watch(isPageActive, (active) => {
    if (active) updateChart();
  });

  // 监听主题变化，刷新节点颜色和边样式
  watch(paletteVersion, () => {
    updateChart();
  });

  onUnmounted(() => {
    destroy();
  });

  /**
   * 处理双击事件 - 切换分支
   */
  function handleNodeDoubleClick(event: any): void {
    const nodeId = resolveGroupActionTargetId(event.node.id);
    logger.info("双击节点，切换分支", { nodeId });

    try {
      store.switchBranch(nodeId);
    } catch (error) {
      errorHandler.error(error, "切换分支失败");
    }
  }

  return {
    nodes,
    edges,
    resolveGroupActionTargetId,
    selectGroupMember: grouping.selectMember,
    toggleGroupProcess: grouping.toggleProcess,
    prepareNodeLocation: grouping.prepareLocation,
    layoutMode,
    debugMode,
    d3Nodes,
    d3Links,
    detailPopupState,
    connectionPreviewState,
    handleNodeDoubleClick,
    handleNodeDragStart,
    handleNodeDrag,
    handleNodeDragStop,
    handleEdgeConnect,
    handleConnectionStart,
    handleConnectionEnd,
    handleNodeMouseEnter,
    handleNodeMouseLeave,
    handleNodeContextMenu,
    handleNodeCopy,
    handleNodeToggleEnabled,
    handleNodeDelete,
    handleNodeRegenerate,
    handleNodeCreateBranch,
    handleNodeViewDetail,
    closeDetailPopup,
    updateChart,
    updateNodeDimensions,
    switchLayoutMode,
    resetLayout,
    toggleDebugMode,
    toggleCompressionExpanded,
    destroy,
  };
}
