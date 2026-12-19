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

<script setup lang="ts">
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { useAgentModelContext } from "@/tools/agent-manager/composables/useAgentModelContext";
import { activeCompressionThreshold } from "@/shared/chat/context-compression-threshold";
import { resolveChatInputBudget } from "@/shared/chat/request-budget";
import { useChatSettings } from "../../../composables/settings/useChatSettings";
import { ElTooltip } from "element-plus";
import { computed } from "vue";
import { X } from "lucide-vue-next";
import { resolveInputToolbarStatuses } from "./inputToolbarStatuses";
import { useInputPanel } from "@/composables/useInputPanel";
import type { ContextPreviewData } from "../../../../../shared/chat/context";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useMessageInputStore } from "../../../stores/messageInputStore";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import { formatTokenCount } from "@/utils/formatTokenCount";
import {
  describeContext,
  formatShare,
  inputShares,
  type ToolbarUsage,
} from "@/shared/chat/context-usage-display";
import ToolbarThinkingControl from "./ToolbarThinkingControl.vue";

const props = defineProps<{
  isDetached?: boolean;
  compact?: boolean;
  statusIds: string[];
  isCanvasEnabled: boolean;
  canvasBindingInfo: { id: string; name: string } | null;
  hasCanvasPendingChanges: boolean;
  contextStats: ContextPreviewData["statistics"] | null;
  requestUsage?: ToolbarUsage;
  contextStatsError?: string | null;
  contextStatsLoading?: boolean;
}>();

const emit = defineEmits<{
  "open-canvas": [anchor: HTMLElement];
  "retry-context-stats": [];
}>();

const { currentAgentId } = useLlmChatUiState();
const statuses = computed(() => resolveInputToolbarStatuses(props.statusIds));
const summary = computed(() =>
  describeContext(props.requestUsage, props.contextStats)
);
const contextTokens = computed(() => summary.value.total);
const { settings } = useChatSettings();
const simple = computed(
  () => settings.value.uiPreferences.simplifyContextUsage !== false
);
const shares = computed(() =>
  inputShares(
    props.requestUsage?.breakdown ?? props.contextStats?.inputBreakdown,
    simple.value
  )
);
const compressionInput = computed(
  () => props.requestUsage?.input ?? contextTokens.value ?? 0
);
const panel = useInputPanel();
const agentStore = useAgentStore();
const inputStore = useMessageInputStore();

const agent = computed(() =>
  currentAgentId.value ? agentStore.getAgentById(currentAgentId.value) : null
);
const { contextLengthLimit } = useAgentModelContext(
  () => inputStore.temporaryModel ?? agent.value
);
const budget = computed(() =>
  resolveChatInputBudget(
    contextLengthLimit.value,
    agent.value?.parameters?.contextManagement?.maxContextTokens
  )
);
const compression = computed(() =>
  activeCompressionThreshold(
    agent.value?.parameters?.contextCompression,
    budget.value
  )
);
const windowLimit = computed(() => contextLengthLimit.value ?? budget.value);
const ratio = computed(() => (contextTokens.value ?? 0) / windowLimit.value);
const usage = computed(() => Math.min(1, ratio.value));
const usedText = computed(() =>
  formatTokenCount(contextTokens.value ?? 0, summary.value.estimated)
);
const occupancy = computed(() => formatShare(ratio.value * 100));
const usageText = computed(
  () => usedText.value + " / " + formatTokenCount(windowLimit.value) + " Token"
);
const usagePopper = {
  modifiers: [
    { name: "flip", options: { padding: 12 } },
    {
      name: "preventOverflow",
      options: { padding: 12, altAxis: true, tether: false },
    },
  ],
};
const unbindCanvas = () => {
  const agent = currentAgentId.value
    ? agentStore.getAgentById(currentAgentId.value)
    : null;
  if (!agent) return;
  if (!agent.toolCallConfig) {
    agent.toolCallConfig = JSON.parse(JSON.stringify(DEFAULT_TOOL_CALL_CONFIG));
  }
  if (!agent.toolCallConfig!.toolSettings) {
    agent.toolCallConfig!.toolSettings = {};
  }
  agent.toolCallConfig!.toolSettings!["web-canvas"] = { canvasId: null };
  agentStore.persistAgent(agent);
};
</script>

<template>
  <template v-for="status in statuses" :key="status.id">
    <ToolbarThinkingControl
      v-if="status.id === 'thinking-control'"
      :compact="props.compact"
    />
    <!-- 续写模型 -->
    <el-tooltip
      v-if="
        status.id === 'continuation-model' && inputStore.continuationModelInfo
      "
      :content="`续写模型: ${inputStore.continuationModelInfo.profileName} - ${inputStore.continuationModelInfo.modelName}`"
      placement="top"
      :show-after="500"
    >
      <div class="temporary-model-indicator continuation-model">
        <component :is="status.icon" :size="14" />
        <span class="model-name" :class="{ compact: props.compact }">{{
          inputStore.continuationModelInfo.modelName
        }}</span>
        <button
          type="button"
          class="clear-btn"
          aria-label="清除续写模型"
          @click="inputStore.clearContinuationModel()"
        >
          <X :size="14" />
        </button>
      </div>
    </el-tooltip>

    <!-- 临时模型 -->
    <el-tooltip
      v-if="status.id === 'temporary-model' && inputStore.temporaryModelInfo"
      :content="`临时模型: ${inputStore.temporaryModelInfo.profileName} - ${inputStore.temporaryModelInfo.modelName}`"
      placement="top"
      :show-after="500"
    >
      <div class="temporary-model-indicator">
        <component :is="status.icon" :size="14" />
        <span class="model-name">{{
          inputStore.temporaryModelInfo.modelName
        }}</span>
        <button
          type="button"
          class="clear-btn"
          aria-label="清除临时模型"
          @click="inputStore.clearTemporaryModel()"
        >
          <X :size="14" />
        </button>
      </div>
    </el-tooltip>

    <!-- 画布状态胶囊 -->
    <el-tooltip
      v-if="status.id === 'canvas' && props.isCanvasEnabled"
      :content="
        props.canvasBindingInfo
          ? `当前绑定画布: ${props.canvasBindingInfo.name} (点击管理)`
          : '画布未绑定 (点击管理)'
      "
      placement="top"
      :show-after="500"
    >
      <div
        class="temporary-model-indicator canvas-indicator"
        :class="{
          'has-pending': props.hasCanvasPendingChanges,
          'is-unbound': !props.canvasBindingInfo,
          'is-active': panel.activePanel.value?.id === 'canvas',
        }"
      >
        <button
          type="button"
          class="canvas-trigger"
          aria-label="画布管理"
          :aria-expanded="
            panel.activePanel.value?.id === 'canvas' && !panel.collapsed.value
          "
          :aria-controls="panel.contentId"
          @click="emit('open-canvas', $event.currentTarget as HTMLElement)"
        >
          <component :is="status.icon" :size="14" />
          <span class="model-name">{{
            props.canvasBindingInfo ? props.canvasBindingInfo.name : "未绑定"
          }}</span>
          <span
            v-if="props.hasCanvasPendingChanges"
            class="pending-pulse"
          ></span>
        </button>
        <button
          v-if="props.canvasBindingInfo"
          type="button"
          class="clear-btn"
          aria-label="解绑当前画布"
          @click.stop="unbindCanvas"
        >
          <X :size="14" />
        </button>
      </div>
    </el-tooltip>

    <button
      v-if="
        status.id === 'context-tokens' &&
        !props.requestUsage?.live &&
        props.contextStatsError
      "
      type="button"
      class="context-stats-error"
      :title="props.contextStatsError + '；点击重新统计'"
      :disabled="props.contextStatsLoading"
      @click="emit('retry-context-stats')"
    >
      {{ props.contextStats ? "统计更新失败 · 重试" : "上下文统计失败 · 重试" }}
    </button>
    <span
      v-else-if="
        status.id === 'context-tokens' &&
        !props.requestUsage &&
        props.contextStatsLoading &&
        !props.contextStats
      "
      role="status"
      class="context-stats-loading"
      >统计中…</span
    >

    <!-- 上下文 Token -->
    <el-tooltip
      v-if="
        !props.compact &&
        status.id === 'context-tokens' &&
        contextTokens !== undefined
      "
      placement="top-end"
      :fallback-placements="['bottom-end', 'top-start', 'bottom-start']"
      :popper-options="usagePopper"
      :show-after="500"
      :enterable="true"
    >
      <template #content>
        <div class="usage-tip">
          <div class="usage-pair usage-title">
            <strong
              >{{
                props.contextStatsError && !props.requestUsage
                  ? "上次上下文统计"
                  : summary.label
              }}
              · {{ contextLengthLimit ? "窗口占用" : "参考占用" }}</strong
            >
            <strong>{{ occupancy }}</strong>
          </div>
          <div class="share-track usage-track" aria-hidden="true">
            <i :style="{ width: usage * 100 + '%' }"></i>
          </div>
          <div>
            {{ usageText
            }}<span v-if="!contextLengthLimit">（按输入上限）</span>
          </div>
          <div v-if="props.requestUsage" class="usage-pair">
            <span
              >输入
              {{
                formatTokenCount(
                  props.requestUsage.input,
                  !props.requestUsage.inputReported
                )
              }}
              <template v-if="budget !== windowLimit">
                / {{ formatTokenCount(budget) }}</template
              ></span
            >
            <span
              >输出
              {{
                formatTokenCount(
                  props.requestUsage.output,
                  !props.requestUsage.outputReported
                )
              }}</span
            >
          </div>
          <div v-if="!props.requestUsage && budget !== windowLimit">
            输入上限 {{ formatTokenCount(budget) }} Token
          </div>
          <div
            v-if="compression && (!simple || compressionInput >= compression)"
          >
            输入压缩阈值 {{ formatTokenCount(compression) }} Token ·
            {{
              compression > budget
                ? "高于当前输入上限"
                : compressionInput >= compression
                  ? "已达阈值"
                  : "还差 " +
                    formatTokenCount(compression - compressionInput) +
                    " Token"
            }}
          </div>
          <div v-if="shares.total" class="usage-details">
            <div class="usage-pair">
              <span>输入构成 · 本地估算</span
              ><span>{{ formatTokenCount(shares.total, true) }}</span>
            </div>
            <div v-for="row in shares.rows" :key="row.key" class="usage-row">
              <span>{{ row.label }}</span
              ><span class="share-track"
                ><i :style="{ width: row.percent + '%' }"></i
              ></span>
              <span>{{ formatTokenCount(row.count) }}</span
              ><span>{{ formatShare(row.percent) }}</span>
            </div>
          </div>
          <div
            v-if="
              props.requestUsage &&
              !props.requestUsage.live &&
              props.contextStats?.totalTokenCount !== undefined &&
              !props.contextStatsError
            "
            class="usage-details usage-pair"
          >
            <span>下次基础上下文</span
            ><span>{{
              formatTokenCount(
                props.contextStats.totalTokenCount,
                props.contextStats.isEstimated
              )
            }}</span>
          </div>
          <div
            v-if="
              !props.requestUsage &&
              props.contextStats &&
              (!simple || props.contextStats.truncatedMessageCount)
            "
            class="usage-details"
          >
            <div v-if="!simple && props.contextStats.postProcessingTokenCount">
              后处理变化:
              {{
                formatTokenCount(
                  props.contextStats.postProcessingTokenCount,
                  props.contextStats.isEstimated
                )
              }}
              tokens
            </div>
            <div
              v-if="props.contextStats.truncatedMessageCount"
              style="color: var(--el-color-warning); margin-top: 2px"
            >
              已截断: {{ props.contextStats.truncatedMessageCount }} 条消息
              <span v-if="props.contextStats.savedTokenCount">
                (省
                {{
                  formatTokenCount(
                    props.contextStats.savedTokenCount,
                    props.contextStats.isEstimated
                  )
                }}
                tokens)
              </span>
            </div>
            <div
              v-if="!simple && props.contextStats.tokenizerName"
              style="margin-top: 4px; opacity: 0.8"
            >
              {{ props.contextStats.isEstimated ? "估算" : "Token 计算" }}
              - {{ props.contextStats.tokenizerName }}
            </div>
          </div>
        </div> </template
      ><span
        class="token-count context-total"
        :aria-label="
          summary.label +
          ' · ' +
          usageText +
          (contextLengthLimit ? ' · ' : ' · 按输入上限 ') +
          occupancy
        "
        tabindex="0"
      >
        <span
          v-if="settings.uiPreferences.contextUsageDisplay === 'ring'"
          class="usage-ring"
        >
          <svg
            viewBox="0 0 28 28"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
          >
            <circle cx="14" cy="14" r="11" opacity=".2" />
            <circle
              cx="14"
              cy="14"
              r="11"
              transform="rotate(-90 14 14)"
              pathLength="100"
              :stroke-dasharray="usage * 100 + ' 100'"
            />
            <path
              v-if="compression && compression <= budget"
              d="M14 0.5V5.5"
              :transform="
                'rotate(' + (360 * compression) / windowLimit + ' 14 14)'
              "
              stroke="var(--text-color)"
            />
          </svg>
          <component :is="status.icon" :size="12" />
        </span>
        <template v-else
          ><component :is="status.icon" :size="14" />{{ usedText }}</template
        >
      </span>
    </el-tooltip>

    <!-- 当前输入 Token 计数 -->
    <el-tooltip
      v-if="
        !props.compact &&
        status.id === 'input-tokens' &&
        (inputStore.tokenCount > 0 || inputStore.isCalculatingTokens)
      "
      :content="
        inputStore.tokenEstimated
          ? '当前输入 Token 数量（估算值）'
          : '当前输入 Token 数量'
      "
      placement="top"
      :show-after="500"
    >
      <span class="token-count input-tokens">
        <component :is="status.icon" :size="14" />
        <span>{{
          formatTokenCount(inputStore.tokenCount, inputStore.tokenEstimated)
        }}</span>
      </span>
    </el-tooltip>
  </template>
</template>

<style scoped>
.context-stats-error {
  border: 0;
  padding: 2px 4px;
  background: transparent;
  color: var(--warning-color);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.context-stats-error:focus-visible {
  outline: 2px solid var(--primary-color);
}
.context-stats-loading {
  color: var(--text-color-secondary);
  font-size: 11px;
}

.token-count {
  font-size: 12px;
  color: var(--text-color-secondary);
  display: flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  font-variant-numeric: tabular-nums;
  user-select: none;
  cursor: help;
}

.token-count svg {
  margin-right: 4px;
  flex-shrink: 0;
}

.token-count.context-total {
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--el-color-primary) 10%, transparent),
    color-mix(in srgb, var(--el-color-primary) 5%, transparent)
  );
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 30%, transparent);
  color: var(--el-color-primary);
  font-weight: 500;
}

.usage-pair {
  display: flex;
  justify-content: space-between;
  gap: 0 12px;
  flex-wrap: wrap;
}
.usage-title {
  font-size: 13px;
  align-items: baseline;
}
.usage-title strong:last-child {
  font-size: 16px;
}
.usage-track {
  margin: 3px 0 6px;
}
.usage-row {
  display: grid;
  align-items: center;
  gap: 8px;
  grid-template-columns: minmax(0, 7.1em) minmax(0, 1fr) 5.3em 3.8em;
  text-align: right;
}
.usage-row > :first-child {
  text-align: left;
}
.share-track {
  height: 4px;
  border-radius: 3px;
  background: color-mix(in srgb, currentColor 15%, transparent);
}
.share-track i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--primary-color);
}
.usage-row .share-track i {
  min-width: 1px;
}
.usage-tip {
  width: min(290px, calc(100vw - 56px));
  box-sizing: border-box;
  padding-inline-end: 3px;
  max-height: calc(100vh - 100px);
  overflow-y: auto;
  overflow-wrap: anywhere;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, currentColor 35%, transparent) transparent;
  line-height: 1.65;
  font-variant-numeric: tabular-nums;
}
@media (max-width: 320px) {
  .usage-row {
    gap: 4px;
    grid-template-columns: minmax(0, 1fr) 5.3em 3.8em;
  }
  .usage-row .share-track {
    display: none;
  }
}
.usage-details {
  font-size: 12px;
  margin-top: 4px;
  border-top: 1px solid var(--border-color);
  padding-top: 4px;
}
.usage-ring {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
}
.token-count .usage-ring svg {
  grid-area: 1/1;
  margin: 0;
}
.usage-ring > svg:first-child {
  width: 24px;
  height: 24px;
}
.token-count.context-total:has(.usage-ring) {
  background: transparent;
  border: 0;
  padding: 0 3px;
}
.token-count.input-tokens {
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--el-color-success) 10%, transparent),
    color-mix(in srgb, var(--el-color-success) 5%, transparent)
  );
  border: 1px solid color-mix(in srgb, var(--el-color-success) 30%, transparent);
  color: var(--el-color-success);
  font-weight: 500;
}

.temporary-model-indicator {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 12px;
  background: rgba(var(--el-color-primary-rgb), 0.1);
  color: var(--el-color-primary);
  font-size: 12px;
  font-weight: 500;
}

.temporary-model-indicator .model-name {
  max-width: 120px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.temporary-model-indicator .model-name.compact {
  max-width: 56px;
}

.temporary-model-indicator .clear-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background-color: transparent;
  color: var(--el-color-primary);
  cursor: pointer;
  transition: all 0.2s;
}

.temporary-model-indicator .clear-btn:hover {
  background-color: rgba(0, 0, 0, 0.1);
}

.continuation-model {
  background: color-mix(
    in srgb,
    var(--el-color-warning) 12%,
    transparent
  ) !important;
  color: var(--el-color-warning) !important;
}

.continuation-model .clear-btn {
  color: var(--el-color-warning) !important;
}

.canvas-indicator {
  cursor: pointer;
  transition: all 0.2s;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 30%, transparent);
}

.canvas-indicator:hover {
  background: rgba(var(--el-color-primary-rgb), 0.2);
  transform: translateY(-1px);
}

.canvas-indicator.has-pending {
  border-color: var(--el-color-warning);
  color: var(--el-color-warning);
  background: rgba(var(--el-color-warning-rgb), 0.1);
}

.canvas-indicator.has-pending .clear-btn {
  color: var(--el-color-warning) !important;
}

.canvas-indicator.is-unbound {
  opacity: 0.6;
  border-style: dashed;
  background: transparent;
}

.canvas-indicator.is-active {
  border-color: var(--primary-color);
  background: rgba(var(--el-color-primary-rgb), 0.2);
}

.pending-pulse {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--el-color-warning);
  box-shadow: 0 0 0 rgba(var(--el-color-warning-rgb), 0.4);
  animation: pulse-dot 2s infinite;
  margin: 0 2px;
}

@keyframes pulse-dot {
  0% {
    transform: scale(0.95);
    box-shadow: 0 0 0 0 rgba(var(--el-color-warning-rgb), 0.7);
  }
  70% {
    transform: scale(1);
    box-shadow: 0 0 0 6px rgba(var(--el-color-warning-rgb), 0);
  }
  100% {
    transform: scale(0.95);
    box-shadow: 0 0 0 0 rgba(var(--el-color-warning-rgb), 0);
  }
}
.canvas-trigger {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.canvas-trigger:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}
</style>
