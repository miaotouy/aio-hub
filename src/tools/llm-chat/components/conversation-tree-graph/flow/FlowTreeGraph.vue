<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<template>
  <div ref="wrapperRef" class="flow-tree-graph-wrapper" tabindex="0">
    <VueFlow
      v-model:nodes="nodes"
      v-model:edges="edges"
      :default-viewport="{ zoom: 1, x: 0, y: 0 }"
      :min-zoom="0.2"
      :max-zoom="4"
      fit-view-on-init
      :nodes-connectable="!readonly"
      @connect="handleEdgeConnect"
      @connect-start="handleConnectionStart"
      @connect-end="handleConnectionEnd"
      @node-double-click="handleNodeDoubleClick"
      @node-drag-start="handleNodeDragStart"
      @node-drag="handleNodeDrag"
      @node-drag-stop="handleNodeDragStop"
      @node-context-menu="handleNodeContextMenu"
      @pane-click="dismissMessageActions(false)"
    >
      <!-- 背景网格 -->
      <Background
        v-if="viewSettings.showBackground"
        pattern-color="#aaa"
        :gap="16"
      />

      <!-- 小地图 -->
      <MiniMap v-if="viewSettings.showMiniMap" />

      <!-- 控制器 -->
      <Controls v-if="viewSettings.showControls">
        <ControlButton title="定位到当前激活节点" @click="locateActiveNode">
          <el-icon><Aim /></el-icon>
        </ControlButton>
      </Controls>

      <!-- 自定义节点 -->
      <template #node-custom="{ data, id }">
        <GraphNode
          :id="id"
          :data="data"
          :message="session?.nodes[id]"
          :compact="viewSettings.nodeDensity === 'compact'"
          :is-connecting="connectionPreviewState.isConnecting"
          :is-target="connectionPreviewState.targetNodeId === id"
          :is-target-valid="connectionPreviewState.isTargetValid"
          @mouseenter="handleNodeMouseEnter(id)"
          @mouseleave="handleNodeMouseLeave()"
          @toggle-expand="toggleCompressionExpanded(id)"
          @select-member="(memberId) => selectActionMember(id, memberId)"
          @toggle-process="(slotId) => toggleGroupProcess(id, slotId)"
        />
      </template>

      <!-- 自定义连接线 -->
      <template #connection-line="props">
        <CustomConnectionLine
          v-bind="props"
          :connection-state="connectionPreviewState"
        />
      </template>
    </VueFlow>

    <GraphNodeToolbar
      :graph-root="wrapperRef"
      :session="session"
      :readonly="readonly"
      @copy="handleNodeCopy"
      @toggle-enabled="handleNodeToggleEnabled"
      @delete="handleNodeDelete"
      @view-detail="handleNodeViewDetail"
      @regenerate="handleNodeRegenerate"
      @create-branch="handleNodeCreateBranch"
      @screenshot="(memberId, picks) => emit('screenshot', memberId, picks)"
    />

    <!-- 状态信息面板 (HUD) -->
    <GraphMessageActionPopup
      v-if="actionPopup"
      ref="actionPopupRef"
      :message="actionPopup.message"
      :name="actionPopup.name"
      :actions="actionPopup.data.actions!"
      :anchor="actionPopup.anchor"
      :viewport-size="graphViewportSize"
      @close="dismissMessageActions"
    />
    <div v-if="viewSettings.showHud" class="graph-hud-panel">
      <div class="hud-item">
        <span class="hud-label">FPS</span>
        <span class="hud-value" :class="{ 'low-fps': graphStats.fps < 30 }">{{
          graphStats.fps
        }}</span>
      </div>
      <div class="hud-item">
        <span class="hud-label">NODES</span>
        <span class="hud-value">{{ nodes.length }}</span>
      </div>
      <div class="hud-item">
        <span class="hud-label">MODE</span>
        <span class="hud-value">{{
          layoutMode === "tree"
            ? "TREE"
            : layoutMode === "physics"
              ? "PHYSICS"
              : "STATIC"
        }}</span>
      </div>
      <div class="hud-item">
        <span class="hud-label">ZOOM</span>
        <span class="hud-value">{{ graphStats.zoom.toFixed(2) }}x</span>
      </div>
    </div>

    <!-- 控制按钮组 -->
    <div class="control-buttons" :class="{ 'is-vertical': isNarrowLayout }">
      <transition name="el-fade-in-linear" mode="out-in">
        <el-button-group
          v-if="isControlsExpanded"
          style="border-radius: 8px"
          :class="{ 'is-vertical': isNarrowLayout }"
        >
          <!-- 布局模式切换按钮 -->
          <el-tooltip
            :content="
              layoutMode === 'tree'
                ? '切换到实时力导向图模式'
                : layoutMode === 'physics'
                  ? '切换到静态树状布局模式'
                  : '切换到动态树状布局模式'
            "
            :placement="isNarrowLayout ? 'left' : 'bottom'"
            :show-after="500"
          >
            <el-button
              :icon="
                layoutMode === 'tree'
                  ? Grid
                  : layoutMode === 'physics'
                    ? Share
                    : Minus
              "
              @click="toggleLayoutMode"
            />
          </el-tooltip>

          <!-- 重置布局按钮 -->
          <el-tooltip
            content="重置布局"
            :placement="isNarrowLayout ? 'left' : 'bottom'"
            :show-after="500"
          >
            <el-button :icon="Refresh" @click="resetLayout" />
          </el-tooltip>

          <!-- 撤销按钮 -->
          <el-tooltip
            v-if="!readonly"
            :content="undoTooltip"
            :placement="isNarrowLayout ? 'left' : 'bottom'"
            :show-after="500"
          >
            <el-button :icon="ArrowLeft" :disabled="!canUndo" @click="undo" />
          </el-tooltip>

          <!-- 重做按钮 -->
          <el-tooltip
            v-if="!readonly"
            :content="redoTooltip"
            :placement="isNarrowLayout ? 'left' : 'bottom'"
            :show-after="500"
          >
            <el-button :icon="ArrowRight" :disabled="!canRedo" @click="redo" />
          </el-tooltip>

          <!-- 历史记录按钮 -->
          <el-tooltip
            v-if="!readonly"
            content="查看操作历史"
            :placement="isNarrowLayout ? 'left' : 'bottom'"
            :show-after="500"
          >
            <el-button
              ref="historyBtnRef"
              :icon="Timer"
              aria-label="操作历史"
              :aria-expanded="historyPanelVisible"
              :type="historyPanelVisible ? 'primary' : 'default'"
            />
          </el-tooltip>

          <!-- 视图设置按钮 -->
          <el-tooltip
            content="视图设置"
            :placement="isNarrowLayout ? 'left' : 'bottom'"
            :show-after="500"
          >
            <el-button ref="viewSettingsBtnRef" :icon="Operation" />
          </el-tooltip>

          <!-- 使用说明按钮 -->
          <el-tooltip
            content="使用说明"
            :placement="isNarrowLayout ? 'left' : 'bottom'"
            :show-after="300"
          >
            <el-button
              :icon="QuestionFilled"
              @click="isUsageGuideVisible = true"
            />
          </el-tooltip>

          <!-- 调试模式切换按钮 - 仅在设置中启用调试模式时显示 -->
          <template v-if="chatSettings.developer.debugModeEnabled">
            <el-tooltip
              :content="debugMode ? '关闭调试叠加层' : '显示调试叠加层'"
              :placement="isNarrowLayout ? 'left' : 'bottom'"
              :show-after="500"
            >
              <el-button
                :icon="View"
                :type="debugMode ? 'primary' : 'default'"
                @click="toggleDebugMode"
              />
            </el-tooltip>

            <!-- 复制调试信息按钮 - 与调试模式按钮一起出现，保持布局稳定 -->
            <el-tooltip
              content="复制调试信息到剪贴板"
              :placement="isNarrowLayout ? 'left' : 'bottom'"
              :show-after="500"
            >
              <el-button
                :icon="CopyDocument"
                :disabled="!debugMode"
                @click="copyDebugInfo"
              />
            </el-tooltip>
          </template>

          <!-- 收起按钮 -->
          <el-tooltip
            content="收起工具栏"
            :placement="isNarrowLayout ? 'left' : 'bottom'"
            :show-after="500"
          >
            <el-button
              class="rotate-icon"
              :icon="DArrowRight"
              @click="isControlsExpanded = false"
            />
          </el-tooltip>
        </el-button-group>

        <!-- 展开按钮 (折叠状态下显示) -->
        <div v-else>
          <el-tooltip
            content="展开工具栏"
            :placement="isNarrowLayout ? 'left' : 'bottom'"
            :show-after="500"
          >
            <el-button
              class="rotate-icon"
              :icon="DArrowLeft"
              circle
              @click="isControlsExpanded = true"
              style="box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1)"
            />
          </el-tooltip>
        </div>
      </transition>
    </div>
    <!-- 使用说明弹窗 -->
    <GraphUsageGuideDialog v-model:visible="isUsageGuideVisible" />

    <!-- D3 调试可视化叠加层 - 仅在设置中启用调试模式且用户开启叠加层时显示 -->
    <svg
      v-if="chatSettings.developer.debugModeEnabled && debugMode"
      ref="debugSvgRef"
      class="debug-overlay"
      :style="{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 10,
      }"
    >
      <defs>
        <marker
          id="arrowhead-debug"
          markerWidth="10"
          markerHeight="7"
          refX="9"
          refY="3.5"
          orient="auto"
        >
          <polygon points="0 0, 10 3.5, 0 7" class="debug-link-arrow" />
        </marker>
        <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="2" result="coloredBlur" />
          <feMerge>
            <feMergeNode in="coloredBlur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      <!-- 绘制连线 -->
      <g class="debug-links">
        <g v-for="link in debugLinkPaths" :key="link?.id">
          <path
            :d="link?.path"
            class="debug-link-path"
            marker-end="url(#arrowhead-debug)"
          />
          <text
            v-if="link?.midpoint"
            :x="link.midpoint.x"
            :y="link.midpoint.y"
            class="debug-text debug-link-text"
          >
            {{ link.debugText }}
          </text>
        </g>
      </g>

      <!-- 绘制节点 -->
      <g class="debug-nodes">
        <g v-for="node in debugNodeRects" :key="node.id">
          <rect
            :x="node.x"
            :y="node.y"
            :width="node.width"
            :height="node.height"
            class="debug-node-rect"
          />
          <circle :cx="node.cx" :cy="node.cy" r="4" class="debug-node-center" />
          <line
            v-if="Math.abs(node.vx) > 0.01 || Math.abs(node.vy) > 0.01"
            :x1="node.cx"
            :y1="node.cy"
            :x2="node.cx + node.vx * 50 * getViewport().zoom"
            :y2="node.cy + node.vy * 50 * getViewport().zoom"
            class="debug-velocity-vector"
            marker-end="url(#arrowhead-velocity)"
          />
          <circle
            v-if="node.fx !== undefined || node.fy !== undefined"
            :cx="node.cx"
            :cy="node.cy"
            r="8"
            class="debug-fixed-marker"
          />

          <!-- 节点信息文本背景 -->
          <rect
            :x="node.x + 2"
            :y="node.y + 4"
            :width="150"
            :height="node.textLines.length * 14 + 2"
            class="debug-text-bg"
          />
          <!-- 节点信息文本 -->
          <text
            :x="node.x + 4"
            :y="node.y + 14"
            class="debug-text debug-node-text"
          >
            <tspan
              v-for="(line, index) in node.textLines"
              :key="index"
              :x="node.x + 4"
              :dy="index === 0 ? 0 : '1.2em'"
            >
              {{ line }}
            </tspan>
          </text>

          <!-- 状态徽章 -->
          <g
            :transform="`translate(${node.x + node.width - 4}, ${node.y + 4})`"
          >
            <g v-if="node.isActiveLeaf">
              <rect
                x="-40"
                y="-2"
                width="40"
                height="14"
                rx="4"
                class="debug-badge-bg-active"
              />
              <text text-anchor="end" y="8" class="debug-badge-text-active">
                ● Active
              </text>
            </g>
            <g
              v-if="!node.isEnabled"
              :transform="`translate(0, ${node.isActiveLeaf ? 16 : 0})`"
            >
              <rect
                x="-50"
                y="-2"
                width="50"
                height="14"
                rx="4"
                class="debug-badge-bg-disabled"
              />
              <text text-anchor="end" y="8" class="debug-badge-text-disabled">
                ● Disabled
              </text>
            </g>
          </g>
        </g>
      </g>

      <!-- 速度向量箭头标记 -->
      <defs>
        <marker
          id="arrowhead-velocity"
          markerWidth="8"
          markerHeight="6"
          refX="7"
          refY="3"
          orient="auto"
        >
          <polygon points="0 0, 8 3, 0 6" class="debug-velocity-arrow" />
        </marker>
      </defs>
    </svg>

    <!-- 右键上下文菜单 -->
    <ContextMenu
      v-if="!readonly"
      v-model:visible="contextMenu.visible"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :items="contextMenu.items"
    />

    <!-- 节点详情悬浮窗 - 使用 Teleport 挂载到 body，避免被父级层叠上下文限制 -->
    <Teleport to="body">
      <GraphNodeDetailPopup
        v-if="session && sessionIndex"
        :session-index="sessionIndex"
        :readonly="readonly"
        :session-detail="session"
        :visible="detailPopupState.visible"
        :message="selectedNodeForDetail"
        :llm-think-rules="agentConfigForDetail.llmThinkRules"
        :rich-text-style-options="agentConfigForDetail.richTextStyleOptions"
        :initial-position="detailPopupState.initialPosition"
        @close="closeDetailPopup"
        @screenshot="(memberId, picks) => emit('screenshot', memberId, picks)"
      />
    </Teleport>

    <!-- 视图设置弹窗 -->
    <el-popover
      :virtual-ref="viewSettingsBtnRef"
      virtual-triggering
      trigger="click"
      :placement="isNarrowLayout ? 'left-start' : 'bottom'"
      :width="200"
    >
      <div class="view-settings-list">
        <div class="view-setting-item">
          <el-checkbox
            :model-value="viewSettings.showBackground"
            @update:model-value="
              (value: boolean | string | number) =>
                updateGraphSetting('showBackground', Boolean(value))
            "
            >显示背景网格</el-checkbox
          >
        </div>
        <div class="view-setting-item">
          <el-checkbox
            :model-value="viewSettings.showMiniMap"
            @update:model-value="
              (value: boolean | string | number) =>
                updateGraphSetting('showMiniMap', Boolean(value))
            "
            >显示小地图</el-checkbox
          >
        </div>
        <div class="view-setting-item">
          <el-checkbox
            :model-value="viewSettings.showControls"
            @update:model-value="
              (value: boolean | string | number) =>
                updateGraphSetting('showControls', Boolean(value))
            "
            >显示控制器</el-checkbox
          >
        </div>
        <div class="view-setting-item">
          <el-checkbox
            :model-value="viewSettings.showHud"
            @update:model-value="
              (value: boolean | string | number) =>
                updateGraphSetting('showHud', Boolean(value))
            "
            >显示信息面板</el-checkbox
          >
        </div>
        <el-divider style="margin: 8px 0" />
        <div class="view-setting-item mode-setting">
          <span class="setting-label">节点密度</span>
          <el-select
            :model-value="viewSettings.nodeDensity"
            size="small"
            style="width: 160px"
            @update:model-value="
              (value: 'comfortable' | 'compact') =>
                updateGraphSetting('nodeDensity', value)
            "
          >
            <el-option label="舒适" value="comfortable" />
            <el-option label="紧凑" value="compact" />
          </el-select>
        </div>
        <div class="view-setting-item">
          <el-checkbox
            :model-value="viewSettings.compactGrouping"
            @update:model-value="
              (value: boolean | string | number) =>
                updateGraphSetting('compactGrouping', Boolean(value))
            "
            >同链过程成组</el-checkbox
          >
        </div>
        <div class="view-setting-item mode-setting">
          <span class="setting-label">消息内选项</span>
          <el-select
            :model-value="viewSettings.messageActions ?? 'inline'"
            aria-label="消息内选项"
            size="small"
            style="width: 160px"
            @update:model-value="
              (value: 'inline' | 'floating') =>
                updateGraphSetting('messageActions', value)
            "
          >
            <el-option label="底部选项" value="inline" />
            <el-option label="选中浮条" value="floating" />
          </el-select>
        </div>
        <div class="view-setting-item mode-setting">
          <span class="setting-label">默认布局模式</span>
          <el-select
            :model-value="viewSettings.defaultLayoutMode"
            @update:model-value="
              (value: 'tree' | 'physics' | 'static') =>
                updateGraphSetting('defaultLayoutMode', value)
            "
            size="small"
            style="width: 160px"
          >
            <el-option label="动态树状" value="tree" />
            <el-option label="物理引力" value="physics" />
            <el-option label="静态树状" value="static" />
          </el-select>
        </div>
      </div>
    </el-popover>

    <!-- 历史记录锚定按钮，交由浮层处理边界避让和关闭。 -->
    <el-popover
      v-model:visible="historyPanelVisible"
      :virtual-ref="historyBtnRef"
      virtual-triggering
      trigger="click"
      :placement="isNarrowLayout ? 'left-start' : 'bottom-end'"
      width="min(380px, calc(100vw - 24px))"
      :popper-style="{ padding: '0', overflow: 'hidden' }"
    >
      <HistoryPanel
        v-if="historyPanelVisible"
        :history-stack="historyStack"
        :current-index="currentHistoryIndex"
        @jump-to="handleJumpToHistory"
        @close="closeHistoryPanel"
      />
    </el-popover>
  </div>
</template>

<script setup lang="ts">
import type { ScreenshotSelection } from "@/tools/llm-chat/components/screenshot/useMessageSelection";
import { getBrowserClipboard } from "@/platform/browser";

import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import {
  ref,
  watch,
  onMounted,
  onUnmounted,
  computed,
  provide,
  nextTick,
} from "vue";
import { useResizeObserver } from "@vueuse/core";
import { storeToRefs } from "pinia";
import { VueFlow, useVueFlow } from "@vue-flow/core";
import { Background } from "@vue-flow/background";
import { MiniMap } from "@vue-flow/minimap";
import { Controls, ControlButton } from "@vue-flow/controls";
import {
  Aim,
  Grid,
  Share,
  Minus,
  View,
  CopyDocument,
  Refresh,
  QuestionFilled,
  ArrowLeft,
  ArrowRight,
  Timer,
  DArrowLeft,
  DArrowRight,
  Operation,
} from "@element-plus/icons-vue";
import customMessage from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { ChatSettings } from "../../../../../shared/chat/types/settings";
import type { ChatSessionDetail } from "../../../../../shared/chat/session";
import type { ChatMessageNode } from "../../../../../shared/chat/types/message";
import { useFlowTreeGraph } from "./composables/useFlowTreeGraph";
import { useGraphStats } from "./composables/useGraphStats";
import { useLlmChatStore } from "../../../stores/llmChatStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useChatSettings } from "../../../composables/settings/useChatSettings";
import { useUserProfileStore } from "../../../stores/userProfileStore";
import { mergeStyleOptions } from "@/tools/rich-text-renderer/utils/styleUtils";
import GraphNode from "./components/GraphNode.vue";
import GraphNodeToolbar from "./components/GraphNodeToolbar.vue";
import GraphNodeDetailPopup from "./components/GraphNodeDetailPopup.vue";
import CustomConnectionLine from "./components/CustomConnectionLine.vue";
import ContextMenu, { type MenuItem } from "../ContextMenu.vue";
import GraphUsageGuideDialog from "./components/GraphUsageGuideDialog.vue";
import HistoryPanel from "./components/HistoryPanel.vue";
import GraphMessageActionPopup from "./components/GraphMessageActionPopup.vue";
import { graphMessageActionsKey } from "./composables/graphMessageActions";
import type { GraphNodeData } from "./composables/graphNodeTypes";
import "@vue-flow/core/dist/style.css";
import "@vue-flow/core/dist/theme-default.css";
import "@vue-flow/controls/dist/style.css";
import "@vue-flow/minimap/dist/style.css";

/**
 * 会话树图组件
 * 使用 Vue Flow + D3.js 力导向布局渲染对话历史的树状结构
 */

interface Props {
  session: ChatSessionDetail | null;
  readonly?: boolean;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  (e: "screenshot", messageId: string, picks?: ScreenshotSelection): void;
}>();

const wrapperRef = ref<HTMLDivElement | null>(null);
const viewSettingsBtnRef = ref();

const {
  getViewport,
  fitView,
  viewport,
  updateNodeData,
  findNode,
  findEdge,
  addNodes,
  addEdges,
  onNodesChange,
  getSelectedNodes,
  addSelectedNodes,
  removeSelectedNodes,
} = useVueFlow();

const updateGraphNodeData = (nodeId: string, data: any): boolean => {
  if (!findNode(nodeId)) return false;
  updateNodeData(nodeId, data, { replace: true });
  return true;
};

const updateGraphEdge = (
  edgeId: string,
  update: { animated: boolean; style: any }
): boolean => {
  const edge = findEdge(edgeId);
  if (!edge) return false;
  edge.animated = update.animated;
  edge.style = update.style;
  return true;
};

const addGraphNodes = (newNodes: any[]): void => {
  addNodes(newNodes);
};

const addGraphEdges = (newEdges: any[]): void => {
  addEdges(newEdges);
};

const isNarrowLayout = ref(false);
const graphViewportSize = ref({ width: 0, height: 0 });

useResizeObserver(wrapperRef, (entries) => {
  const entry = entries[0];
  const { width, height } = entry.contentRect;
  graphViewportSize.value = { width, height };
  // 当宽度小于此值时切换为垂直布局
  isNarrowLayout.value = width < 600;
});

// Composable
const { currentAgentId } = useLlmChatUiState();
const agentStore = useAgentStore();
const userProfileStore = useUserProfileStore();
const llmChatStore = useLlmChatStore();
const {
  settings: chatSettings,
  updateSettings,
  loadSettings,
} = useChatSettings();
const settingsErrors = createModuleErrorHandler("FlowTreeGraph");
void loadSettings().catch((error) =>
  settingsErrors.error(error, "聊天设置加载失败")
);
const viewSettings = computed(() => chatSettings.value.graphView);
const isUsageGuideVisible = ref(false);
function updateGraphSetting<K extends keyof ChatSettings["graphView"]>(
  key: K,
  value: ChatSettings["graphView"][K]
) {
  void updateSettings({ graphView: { [key]: value } }).catch((error) =>
    settingsErrors.error(error, "关系图设置保存失败，请重试")
  );
}
const isControlsExpanded = computed({
  get: () => chatSettings.value.graphView.isControlsExpanded,
  set: (value) => updateGraphSetting("isControlsExpanded", value),
});

const historyBtnRef = ref();
const historyPanelVisible = ref(false);

// 上下文菜单状态
const contextMenu = ref({
  visible: false,
  x: 0,
  y: 0,
  items: [] as MenuItem[],
});

// Composable
const {
  nodes,
  edges,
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
  handleNodeContextMenu: onNodeContextMenu,
  handleNodeCopy,
  handleNodeToggleEnabled,
  handleNodeDelete,
  handleNodeViewDetail: onNodeViewDetail,
  handleNodeRegenerate,
  handleNodeCreateBranch,
  handleEdgeConnect,
  handleConnectionStart,
  handleConnectionEnd,
  handleNodeMouseEnter,
  handleNodeMouseLeave,
  closeDetailPopup,
  updateChart,
  updateNodeDimensions,
  switchLayoutMode,
  toggleDebugMode,
  resetLayout,
  toggleCompressionExpanded,
  resolveGroupActionTargetId,
  selectGroupMember,
  toggleGroupProcess,
  prepareNodeLocation,
} = useFlowTreeGraph(
  () => props.session,
  contextMenu,
  wrapperRef,
  updateGraphNodeData,
  updateGraphEdge,
  addGraphNodes,
  addGraphEdges
);

const actionPopupRef = ref<InstanceType<typeof GraphMessageActionPopup>>();
const forcedActionId = ref<string>();
const dismissedActionId = ref<string>();
let actionReturnTarget: HTMLElement | null = null;
const floatingMessageActions = computed(
  () =>
    viewSettings.value.messageActions === "floating" ||
    viewport.value.zoom < 0.8
);
const selectedActionNode = computed(
  () => getSelectedNodes.value[getSelectedNodes.value.length - 1]
);
const selectedActionId = computed(() => {
  const node = selectedActionNode.value;
  return node ? (node.data.selectedMemberId ?? node.id) : undefined;
});
watch(
  [
    selectedActionId,
    () => props.session?.id,
    () => viewSettings.value.messageActions,
    floatingMessageActions,
  ],
  () => {
    forcedActionId.value = undefined;
    dismissedActionId.value = undefined;
  }
);
provide(
  graphMessageActionsKey,
  computed(() => ({
    sessionId: props.session?.id,
    readonly: !!props.readonly,
    floating: floatingMessageActions.value,
    open: openMessageActions,
  }))
);
async function openMessageActions(messageId: string, event: Event) {
  const owner = nodes.value.find(
    (node) =>
      node.id === messageId ||
      node.data.memberData?.some(
        (m: { message: ChatMessageNode }) => m.message.id === messageId
      )
  );
  if (!owner) return;
  actionReturnTarget =
    event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  selectActionMember(owner.id, messageId);
  await nextTick();
  forcedActionId.value = messageId;
  dismissedActionId.value = undefined;
  if (event instanceof MouseEvent && event.detail === 0) {
    await nextTick();
    actionPopupRef.value?.$el.querySelector("button")?.focus();
  }
}
function selectActionMember(graphId: string, messageId: string) {
  selectGroupMember(graphId, messageId);
  const node = findNode(graphId);
  if (node && !node.selected) {
    removeSelectedNodes(getSelectedNodes.value);
    addSelectedNodes([node]);
  }
}
function dismissMessageActions(restoreFocus = true) {
  dismissedActionId.value = selectedActionId.value;
  forcedActionId.value = undefined;
  if (restoreFocus && actionReturnTarget?.isConnected)
    actionReturnTarget.focus({ preventScroll: true });
  actionReturnTarget = null;
}
const actionPopup = computed(() => {
  const node = selectedActionNode.value;
  const messageId = selectedActionId.value;
  if (
    !node ||
    !messageId ||
    dismissedActionId.value === messageId ||
    (!floatingMessageActions.value && forcedActionId.value !== messageId)
  )
    return null;
  const data: GraphNodeData =
    node.data.memberData?.find(
      (m: { message: ChatMessageNode }) => m.message.id === messageId
    )?.data ?? node.data;
  const message = props.session?.nodes[messageId];
  if (!message || !data.actions?.length) return null;
  if (
    node.data.group?.slots.some(
      (slot: { kind: string; expanded: boolean; members: ChatMessageNode[] }) =>
        slot.kind === "process" &&
        !slot.expanded &&
        slot.members.some((member) => member.id === messageId)
    )
  )
    return null;
  const { x, y, zoom } = viewport.value;
  const anchor = {
    x: node.computedPosition.x * zoom + x,
    y: node.computedPosition.y * zoom + y,
    width: node.dimensions.width * zoom,
    height: node.dimensions.height * zoom,
  };
  if (
    anchor.x + anchor.width < 0 ||
    anchor.y + anchor.height < 0 ||
    anchor.x > graphViewportSize.value.width ||
    anchor.y > graphViewportSize.value.height
  )
    return null;
  const members = node.data.group?.members as ChatMessageNode[] | undefined;
  const name =
    members && members.length > 1
      ? `${data.name} · 分段 ${members.findIndex((member) => member.id === messageId) + 1}/${members.length}`
      : data.name;
  return { message, data, anchor, name };
});

// 从 store 中获取历史记录相关的功能和状态
// 使用 storeToRefs 来保持 canUndo 和 canRedo 的响应性
const { canUndo, canRedo } = storeToRefs(llmChatStore);
const { undo, redo, jumpToHistory } = llmChatStore;

// 格式化快捷键显示文本
const formatShortcutDisplay = (shortcut: string): string => {
  if (shortcut === "none") return "";

  const parts = shortcut.split("+");
  return parts
    .map((part) => {
      const normalized = part.toLowerCase();
      if (normalized === "ctrl" || normalized === "cmd") return "Ctrl/Cmd";
      if (normalized === "shift") return "Shift";
      if (normalized === "alt") return "Alt";
      if (normalized === "backspace") return "Backspace";
      return part.toUpperCase();
    })
    .join(" + ");
};

// 动态生成撤销/重做按钮的提示文本
const undoTooltip = computed(() => {
  const shortcut = chatSettings.value.shortcuts.undo;
  if (shortcut === "none") return "撤销";
  return `撤销 (${formatShortcutDisplay(shortcut)})`;
});

const redoTooltip = computed(() => {
  const shortcut = chatSettings.value.shortcuts.redo;
  if (shortcut === "none") return "重做";
  return `重做 (${formatShortcutDisplay(shortcut)})`;
});

// 获取历史记录堆栈和当前索引
const historyStack = computed(() => props.session?.history ?? []);
// 获取会话索引
const sessionIndex = computed(() => {
  if (!props.session) return null;
  return llmChatStore.sessionIndexMap.get(props.session.id) || null;
});
const currentHistoryIndex = computed(() => props.session?.historyIndex ?? 0);

// 关闭历史记录面板
const closeHistoryPanel = () => {
  historyPanelVisible.value = false;
};

// 处理历史跳转
const handleJumpToHistory = (index: number) => {
  if (!props.session) return;

  jumpToHistory(index);

  // 关闭面板
  closeHistoryPanel();
};

// 包装右键菜单处理器以适配 Vue Flow 的事件参数
const handleNodeContextMenu = (event: any) => {
  const mouseEvent = event.event as MouseEvent;
  if (props.readonly) {
    mouseEvent.preventDefault();
    onNodeViewDetail(resolveGroupActionTargetId(event.node.id), mouseEvent);
  } else {
    const memberId = resolveGroupActionTargetId(event.node.id);
    onNodeContextMenu(mouseEvent, memberId);
    const group = event.node.data.group;
    if (group?.members.length > 1)
      contextMenu.value.items.unshift({
        label:
          "分段 " +
          (group.members.findIndex((m: ChatMessageNode) => m.id === memberId) +
            1) +
          "/" +
          group.members.length,
        disabled: true,
        action: () => {},
      });
  }
};

// 包装查看详情处理器，从 GraphNode 的事件中获取 MouseEvent
const handleNodeViewDetail = (nodeId: string, event: MouseEvent) => {
  onNodeViewDetail(nodeId, event);
};

// 计算选中节点用于详情显示
const selectedNodeForDetail = computed<ChatMessageNode | null>(() => {
  if (
    !detailPopupState.value.nodeId ||
    !props.session ||
    !props.session.nodes
  ) {
    return null;
  }
  return props.session.nodes[detailPopupState.value.nodeId] || null;
});

// 计算选中节点对应的 Agent 配置
const agentConfigForDetail = computed(() => {
  const message = selectedNodeForDetail.value;
  const agent = agentStore.getAgentById(
    message?.metadata?.agentId || currentAgentId.value || ""
  );
  const profile = userProfileStore.getEffectiveProfile(
    message?.metadata?.userProfileId || agent?.userProfileId
  );
  const userStyle =
    message?.role === "user" && profile?.richTextStyleBehavior === "custom"
      ? profile.richTextStyleOptions
      : agent?.richTextStyleOptions;
  return {
    llmThinkRules: agent?.llmThinkRules,
    richTextStyleOptions: mergeStyleOptions(
      chatSettings.value.uiPreferences.markdownStyle,
      userStyle
    ),
  };
});

// 切换布局模式
const toggleLayoutMode = () => {
  const modes: ("tree" | "physics" | "static")[] = [
    "tree",
    "physics",
    "static",
  ];
  const currentIndex = modes.indexOf(layoutMode.value);
  const newMode = modes[(currentIndex + 1) % modes.length];
  switchLayoutMode(newMode);
};

// 复制调试信息
const copyDebugInfo = () => {
  if (!debugMode.value) {
    return;
  }

  try {
    const viewport = getViewport();

    // 收集节点信息
    const nodesInfo = debugNodeRects.value.map((node) => {
      const d3Node = d3Nodes.value.find((n) => n.id === node.id);
      return {
        id: node.id,
        depth: node.depth,
        position: {
          x: (d3Node?.x ?? 0).toFixed(2),
          y: (d3Node?.y ?? 0).toFixed(2),
          screenX: node.x.toFixed(2),
          screenY: node.y.toFixed(2),
        },
        velocity: {
          vx: (d3Node?.vx ?? 0).toFixed(3),
          vy: (d3Node?.vy ?? 0).toFixed(3),
          speed: (
            Math.sqrt((d3Node?.vx ?? 0) ** 2 + (d3Node?.vy ?? 0) ** 2) * 50
          ).toFixed(2),
        },
        size: {
          width: (d3Node?.width ?? 0).toFixed(0),
          height: (d3Node?.height ?? 0).toFixed(0),
        },
        fixed:
          d3Node?.fx !== undefined &&
          d3Node?.fx !== null &&
          d3Node?.fy !== undefined &&
          d3Node?.fy !== null
            ? { fx: d3Node.fx.toFixed(2), fy: d3Node.fy.toFixed(2) }
            : null,
        state: {
          isActiveLeaf: node.isActiveLeaf,
          isEnabled: node.isEnabled,
        },
      };
    });

    // 收集连线信息
    const linksInfo = debugLinkPaths.value
      .filter((link) => link !== null)
      .map((link) => {
        const d3Link = d3Links.value.find(
          (l) =>
            (typeof l.source === "object" ? l.source.id : l.source) ===
              link?.sourceId &&
            (typeof l.target === "object" ? l.target.id : l.target) ===
              link?.targetId
        );

        return {
          source: link?.sourceId.slice(0, 8),
          target: link?.targetId.slice(0, 8),
          debug: (d3Link as unknown as { _debug?: any })?._debug || null,
        };
      });

    // 构建完整的调试信息对象
    const debugInfo = {
      timestamp: new Date().toISOString(),
      layoutMode: layoutMode.value,
      viewport: {
        zoom: viewport.zoom.toFixed(3),
        x: viewport.x.toFixed(2),
        y: viewport.y.toFixed(2),
      },
      statistics: {
        totalNodes: nodesInfo.length,
        totalLinks: linksInfo.length,
        activeLeaves: nodesInfo.filter((n) => n.state.isActiveLeaf).length,
        disabledNodes: nodesInfo.filter((n) => !n.state.isEnabled).length,
        fixedNodes: nodesInfo.filter((n) => n.fixed !== null).length,
      },
      nodes: nodesInfo,
      links: linksInfo,
    };

    // 复制到剪贴板
    const jsonString = JSON.stringify(debugInfo, null, 2);
    getBrowserClipboard()
      .writeText(jsonString)
      .then(
        () => {
          customMessage.success(
            `已复制调试信息 (${nodesInfo.length} 节点, ${linksInfo.length} 连线)`
          );
        },
        (err) => {
          console.error("复制失败:", err);
          customMessage.error("复制失败，请查看控制台");
        }
      );
  } catch (error) {
    console.error("生成调试信息时出错:", error);
    customMessage.error("生成调试信息失败");
  }
};

// 监听会话 ID 变化（切换会话时自动聚焦到当前对话末端）
watch(
  () => props.session?.id,
  (newId, oldId) => {
    if (newId && newId !== oldId) {
      // 切换会话后，等待图表更新和渲染完成再聚焦
      setTimeout(() => {
        locateActiveNode();
      }, 300);
    }
  }
);

// 组件挂载时立即更新一次图表
onMounted(() => {
  // 应用默认布局模式
  if (
    viewSettings.value.defaultLayoutMode &&
    layoutMode.value !== viewSettings.value.defaultLayoutMode
  ) {
    switchLayoutMode(viewSettings.value.defaultLayoutMode);
  }
  updateChart();

  // 首次挂载时自动聚焦到激活节点（当前对话末端）
  setTimeout(() => {
    locateActiveNode();
  }, 300);
});

/**
 * 定位到当前激活节点
 */
const locateNode = async (nodeId: string) => {
  const groupId = prepareNodeLocation(nodeId);
  await nextTick();
  // ResizeObserver and Vue Flow report the expanded card's dimensions before framing it.
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  );
  if (!findNode(groupId)) return;
  await fitView({ nodes: [groupId], padding: 2, maxZoom: 1, duration: 400 });
  const segment = wrapperRef.value?.querySelector<HTMLElement>(
    '[data-message-id="' + CSS.escape(nodeId) + '"]'
  );
  const scroll = segment?.closest<HTMLElement>(".process-steps");
  if (segment && scroll) {
    scroll.scrollTop +=
      segment.getBoundingClientRect().top -
      scroll.getBoundingClientRect().top -
      (scroll.clientHeight - segment.offsetHeight) / 2;
  }
};
defineExpose({ locateNode });

const locateActiveNode = () => {
  const activeId = props.session?.activeLeafId;
  if (!activeId) {
    customMessage.warning("当前没有激活的节点");
    return;
  }

  locateNode(activeId);
};

// 统计刷新随缓存页面暂停，返回后重新采样。
const graphStats = useGraphStats(() => viewSettings.value.showHud, getViewport);

// Vue Flow 会批量上报尺寸变更，只把实际变化的节点交给 D3。
const dimensionChangeHook = onNodesChange((changeOrChanges) => {
  const changes = Array.isArray(changeOrChanges)
    ? changeOrChanges
    : [changeOrChanges];
  const dimensionsMap = new Map<string, { width: number; height: number }>();

  for (const change of changes) {
    if (change.type !== "dimensions" || !change.dimensions) continue;
    dimensionsMap.set(change.id, change.dimensions);
  }

  if (dimensionsMap.size > 0) {
    updateNodeDimensions(dimensionsMap);
  }
});

onUnmounted(() => {
  dimensionChangeHook.off();
});

// SVG 调试层相关
// const debugSvgRef = ref<SVGSVGElement | null>(null);

// 将 D3 坐标转换为 SVG 视口坐标
const transformD3ToSvg = (x: number, y: number) => {
  const viewport = getViewport();
  return {
    x: x * viewport.zoom + viewport.x,
    y: y * viewport.zoom + viewport.y,
  };
};

// 计算调试节点的矩形属性
const debugNodeRects = computed(() => {
  if (!debugMode.value) return [];
  const viewport = getViewport();
  return d3Nodes.value.map((node) => {
    const pos = transformD3ToSvg(node.x ?? 0, node.y ?? 0);

    const textLines = [
      `ID: ${node.id.slice(0, 8)} | Depth: ${node.depth}`,
      `Pos: (${pos.x.toFixed(0)}, ${pos.y.toFixed(0)})`,
      `Vel: (${(node.vx ?? 0).toFixed(1)}, ${(node.vy ?? 0).toFixed(1)}) | Speed: ${(Math.sqrt((node.vx ?? 0) ** 2 + (node.vy ?? 0) ** 2) * 50).toFixed(1)}`,
      `Size: ${node.width.toFixed(0)}x${node.height.toFixed(0)}`,
    ];
    if (
      node.fx !== undefined &&
      node.fx !== null &&
      node.fy !== undefined &&
      node.fy !== null
    ) {
      textLines.push(`Fixed: (${node.fx.toFixed(0)}, ${node.fy.toFixed(0)})`);
    }

    return {
      id: node.id,
      x: pos.x - (node.width / 2) * viewport.zoom,
      y: pos.y - (node.height / 2) * viewport.zoom,
      width: node.width * viewport.zoom,
      height: node.height * viewport.zoom,
      cx: pos.x,
      cy: pos.y,
      vx: node.vx ?? 0,
      vy: node.vy ?? 0,
      fx: node.fx,
      fy: node.fy,
      depth: node.depth,
      isActiveLeaf: node.isActiveLeaf,
      isEnabled: node.isEnabled,
      textLines,
    };
  });
});

// 计算调试连线的路径
const debugLinkPaths = computed(() => {
  if (!debugMode.value) return [];
  return d3Links.value
    .map((link, index) => {
      const source =
        typeof link.source === "object"
          ? link.source
          : d3Nodes.value.find((n) => n.id === link.source);
      const target =
        typeof link.target === "object"
          ? link.target
          : d3Nodes.value.find((n) => n.id === link.target);

      if (!source || !target) return null;

      const sourcePos = transformD3ToSvg(source.x ?? 0, source.y ?? 0);
      const targetPos = transformD3ToSvg(target.x ?? 0, target.y ?? 0);

      const midpoint = {
        x: (sourcePos.x + targetPos.x) / 2,
        y: (sourcePos.y + targetPos.y) / 2,
      };

      let debugText = "";
      if (link._debug) {
        const debugInfo = link._debug;
        debugText = `str: ${debugInfo.strength}, dist: ${debugInfo.distance}`;
      }

      return {
        id: `link-${index}`,
        path: `M ${sourcePos.x} ${sourcePos.y} L ${targetPos.x} ${targetPos.y}`,
        sourceId:
          typeof link.source === "object" ? link.source.id : link.source,
        targetId:
          typeof link.target === "object" ? link.target.id : link.target,
        midpoint,
        debugText,
      };
    })
    .filter(Boolean);
});
</script>

<style scoped>
.flow-tree-graph-wrapper {
  width: 100%;
  height: 100%;
  position: relative;
  background-color: var(--card-bg);
  /* border-radius: 8px; */
  box-sizing: border-box;
  outline: none;
}

/* Vue Flow 容器样式调整 */
.flow-tree-graph-wrapper :deep(.vue-flow) {
  background-color: transparent;
}

/* 自定义控制器样式 */
.flow-tree-graph-wrapper :deep(.vue-flow__controls) {
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
}

.flow-tree-graph-wrapper :deep(.vue-flow__controls-button) {
  background-color: transparent;
  border-bottom: var(--border-width) solid var(--border-color);
  color: var(--el-text-color-primary);
}

.flow-tree-graph-wrapper :deep(.vue-flow__controls-button:hover) {
  background-color: var(--el-fill-color-light);
}

.flow-tree-graph-wrapper :deep(.vue-flow__controls-button:last-child) {
  border-bottom: none;
}

.flow-tree-graph-wrapper :deep(.vue-flow__controls-button svg) {
  fill: currentColor;
}

/* 自定义小地图样式 */
.flow-tree-graph-wrapper :deep(.vue-flow__minimap) {
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
}

.flow-tree-graph-wrapper :deep(.vue-flow__minimap-mask) {
  fill: var(--el-color-primary);
  fill-opacity: 0.2;
  stroke: var(--el-color-primary);
  stroke-width: 2;
}

/* 自定义背景样式 */
.flow-tree-graph-wrapper :deep(.vue-flow__background) {
  opacity: 0.3;
}

/* 暗色主题适配 */
.dark .flow-tree-graph-wrapper :deep(.vue-flow__controls),
.dark .flow-tree-graph-wrapper :deep(.vue-flow__minimap) {
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
}

/* 控制按钮组 */
.control-buttons {
  position: absolute;
  top: 86px;
  right: 16px;
  z-index: 50;
  display: flex;
  gap: 8px;
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 8px;
  border-color: var(--border-color);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
}

.control-buttons :deep(.el-button) {
  background-color: transparent;
  border-color: transparent;
}

.control-buttons :deep(.el-button:hover) {
  background-color: var(--el-fill-color-light);
}

.dark .control-buttons :deep(.el-button-group) {
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
}

/* 垂直布局适配 */
.control-buttons.is-vertical {
  width: auto;
  flex-direction: column;
}

.el-button-group.is-vertical {
  display: flex;
  flex-direction: column;
}

.el-button-group.is-vertical > .el-button {
  margin-left: 0 !important;
  width: 32px;
  height: 32px;
  padding: 8px;
}

.el-button-group.is-vertical > .el-button:not(:last-child) {
  margin-bottom: -1px;
}

.el-button-group.is-vertical > .el-button:first-child {
  border-top-left-radius: 8px;
  border-top-right-radius: 8px;
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
}

.el-button-group.is-vertical > .el-button:last-child {
  border-top-left-radius: 0;
  border-top-right-radius: 0;
  border-bottom-left-radius: 8px;
  border-bottom-right-radius: 8px;
  border-bottom: none;
}

.el-button-group.is-vertical > .el-button:not(:first-child):not(:last-child) {
  border-radius: 0;
}

/* 垂直布局时旋转特定图标 (收起/展开按钮) */
.is-vertical .rotate-icon :deep(.el-icon) {
  transform: rotate(-90deg);
}

/* HUD 面板样式 */
.graph-hud-panel {
  position: absolute;
  top: 86px;
  left: 16px;
  z-index: 50;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 12px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 6px;

  pointer-events: none; /* 允许点击穿透 */
  user-select: none;
  font-family: "Cascadia Code", "Fira Code", monospace;
  font-size: 11px;
  color: var(--el-text-color-primary);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
  transition: opacity 0.3s ease;

  border: var(--border-width) solid var(--border-color);
}

.hud-item {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  line-height: 1.4;
}

.hud-label {
  color: var(--el-text-color-secondary);
  font-weight: bold;
}

.hud-value {
  font-weight: 500;
  min-width: 40px;
  text-align: right;
}

.hud-value.low-fps {
  color: var(--el-color-danger);
}

/* 调试叠加层 */
.debug-overlay {
  pointer-events: none;
  user-select: none;
  filter: drop-shadow(0 0 2px rgba(0, 0, 0, 0.5));
}

.debug-overlay .debug-text {
  font-family: "Cascadia Code", "Fira Code", monospace;
  font-size: 10px;
  fill: #e0e0e0;
  paint-order: stroke;
  stroke: #1a1a1a;
  stroke-width: 2px;
  stroke-linejoin: round;
}

.debug-overlay .debug-link-text {
  font-weight: bold;
  fill: #f0f0f0;
}

.debug-overlay .debug-node-text {
  font-size: 11px;
  font-weight: 500;
}

.debug-text-bg {
  fill: rgba(26, 26, 26, 0.6);
  backdrop-filter: blur(2px);
  rx: 3px;
}

.debug-link-path {
  stroke: var(--el-color-danger);
  stroke-width: 1.5;
  fill: none;
  stroke-dasharray: 4, 4;
  opacity: 0.7;
}

.debug-link-arrow {
  fill: var(--el-color-danger);
}

.debug-node-rect {
  fill: rgba(var(--el-color-danger-rgb), 0.08);
  stroke: var(--el-color-danger);
  stroke-width: 1.5;
  stroke-dasharray: 3, 3;
  rx: 4px;
}

.debug-node-center {
  fill: var(--el-color-danger);
  filter: url(#glow);
}

.debug-velocity-vector {
  stroke: var(--el-color-success);
  stroke-width: 2;
  opacity: 0.8;
}

.debug-velocity-arrow {
  fill: var(--el-color-success);
}

.debug-fixed-marker {
  fill: none;
  stroke: var(--el-color-warning);
  stroke-width: 2.5;
  stroke-dasharray: 5, 2;
}

/* 状态徽章样式 */
.debug-badge-bg-active {
  fill: rgba(var(--el-color-error-rgb), 0.7);
}
.debug-badge-text-active {
  fill: white;
  font-size: 10px;
  font-weight: bold;
  text-anchor: end;
}
.debug-badge-bg-disabled {
  fill: rgba(128, 128, 128, 0.7);
}
.debug-badge-text-disabled {
  fill: #e0e0e0;
  font-size: 10px;
  font-weight: bold;
  text-anchor: end;
}

.el-button {
  backdrop-filter: none;
}

.view-settings-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.view-setting-item {
  display: flex;
  align-items: center;
}

.view-setting-item :deep(.el-checkbox) {
  margin-right: 0;
  width: 100%;
}

.mode-setting {
  flex-direction: column;
  align-items: flex-start !important;
  gap: 4px;
}

.setting-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
</style>
