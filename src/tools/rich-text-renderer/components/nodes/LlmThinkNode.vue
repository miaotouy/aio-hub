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
  <div
    class="llm-think-node"
    :class="{ 'is-collapsed': isCollapsed, 'is-thinking': isThinking }"
  >
    <button
      type="button"
      class="llm-think-header"
      :aria-expanded="!isCollapsed"
      @click="toggleCollapse"
    >
      <span class="llm-think-title">
        <span class="llm-think-icon" :class="{ 'is-expanded': !isCollapsed }">
          <ChevronRight :size="16" />
        </span>
        <span class="llm-think-label">{{
          isThinking ? "思考中" : props.displayName
        }}</span>
        <el-tag
          v-if="props.rawTagName"
          size="small"
          type="primary"
          effect="light"
          >{{ props.rawTagName }}</el-tag
        >
        <!-- 思考用时显示 -->
        <span v-if="thinkingTimeFormatted" class="thinking-time">{{
          thinkingTimeFormatted
        }}</span>
        <!-- 思考中指示器 -->
        <span v-if="isThinking" class="thinking-indicator" aria-hidden="true">
          <span class="thinking-dot"></span>
          <span class="thinking-dot"></span>
          <span class="thinking-dot"></span>
        </span>
      </span>

      <!-- 思考预览（仅在折叠时显示） -->
      <span
        v-if="isCollapsed && previewContent"
        class="think-preview"
        aria-hidden="true"
      >
        {{ previewContent }}
      </span>
    </button>

    <div v-if="!isCollapsed" class="header-actions">
      <!-- 切换渲染/原始视图 -->
      <el-tooltip
        :content="showRaw ? '显示渲染内容' : '显示原始文本'"
        :show-after="300"
      >
        <button
          type="button"
          :aria-label="showRaw ? '显示渲染内容' : '显示原始文本'"
          class="action-btn"
          :class="{ 'action-btn-active': showRaw }"
          @click.stop="toggleRawView"
        >
          <Code2 :size="14" />
        </button>
      </el-tooltip>

      <!-- 复制按钮 -->
      <el-tooltip :content="copied ? '已复制' : '复制内容'" :show-after="300">
        <button
          type="button"
          :aria-label="copied ? '已复制' : '复制内容'"
          class="action-btn"
          :class="{ 'action-btn-active': copied }"
          @click.stop="copyContent"
        >
          <Check v-if="copied" :size="14" />
          <Copy v-else :size="14" />
        </button>
      </el-tooltip>
    </div>
    <div v-if="bodyInitialized" v-show="!isCollapsed" class="llm-think-content">
      <!-- 原始文本视图 -->
      <pre v-if="showRaw" class="raw-content">{{ props.rawContent }}</pre>
      <!-- 渲染内容视图 -->
      <div v-else class="rendered-content">
        <!-- 使用默认插槽渲染内部 AST，由 AstNodeRenderer 递归提供 -->
        <slot :content="bodyContent" :expanded="!isCollapsed" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { getBrowserClipboard } from "@/platform/browser";

import { useRendererNodeState } from "../../composables/useRendererViewState";
import { ref, onMounted, onBeforeUnmount, computed, watch } from "vue";
import { useThrottleFn } from "@vueuse/core";
import { Copy, Check, Code2, ChevronRight } from "lucide-vue-next";
import { customMessage } from "@/utils/customMessage";
import { tokenCalculatorService } from "@/tools/token-calculator/token-calculator.registry";

interface Props {
  nodeId?: string;
  rawTagName?: string;
  ruleId: string;
  displayName: string;
  collapsedByDefault: boolean;
  rawContent?: string; // 原始文本内容
  isThinking?: boolean; // 是否正在思考中
  generationMeta?: {
    requestStartTime?: number;
    requestEndTime?: number;
    reasoningStartTime?: number;
    reasoningEndTime?: number;
    reasoningActive?: boolean;
    reasoningActiveSince?: number;
    reasoningDurationMs?: number;
    firstTokenTime?: number;
    tokensPerSecond?: number;
    usage?: {
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
    };
    modelId?: string;
  };
}

const props = withDefaults(defineProps<Props>(), {
  isThinking: false,
});

const viewState = useRendererNodeState(() => props.nodeId, "think");
const isCollapsed = viewState.ref("isCollapsed", props.collapsedByDefault);
const showRaw = viewState.ref("showRaw", false);
// Keep an opened subtree for local viewer state; hidden reasoning stays at its last read snapshot.
const bodyInitialized = ref(false);
const bodyContent = ref("");
watch(
  [() => props.rawContent, isCollapsed],
  ([content, collapsed]) => {
    if (collapsed) return;
    bodyInitialized.value = true;
    bodyContent.value = content ?? "";
  },
  { immediate: true, flush: "sync" }
);
const copied = ref(false);
const isThinking = computed(() => props.isThinking);

// 实时计时状态（用于流式传输期间的实时显示和持久化）
const realtimeDurationMs = viewState.ref<number | null>(
  "realtimeDurationMs",
  null
);
const timerId = ref<number | null>(null);
// 本地记录的开始时间（用于正文捕获等没有 meta 信息的场景）
const localStartTime = viewState.ref<number | null>("localStartTime", null);
// 估算时长（用于历史记录回显）
const estimatedDurationMs = ref<number | null>(null);

// 格式化时间（毫秒 -> 可读字符串）
const formatDuration = (ms: number): string => {
  if (ms < 1000) {
    return `${ms}ms`;
  } else if (ms < 60000) {
    return `${(ms / 1000).toFixed(1)}s`;
  } else {
    const minutes = Math.floor(ms / 60000);
    const seconds = ((ms % 60000) / 1000).toFixed(0);
    return `${minutes}m ${seconds}s`;
  }
};

// 计算并格式化思考时间
const thinkingTimeFormatted = computed(() => {
  // 1. 优先使用实时计时结果（流式期间或持久化后）
  if (realtimeDurationMs.value !== null) {
    return formatDuration(realtimeDurationMs.value);
  }

  // 2. 尝试从元数据计算（仅限 reasoning-metadata 节点）
  if (props.ruleId === "reasoning-metadata" && props.generationMeta) {
    const meta = props.generationMeta;

    if (meta.reasoningDurationMs !== undefined) {
      const activeDuration =
        props.isThinking && meta.reasoningActiveSince
          ? Math.max(0, Date.now() - meta.reasoningActiveSince)
          : 0;
      return formatDuration(meta.reasoningDurationMs + activeDuration);
    }

    // 方案A: 优先使用思考时间戳
    if (meta.reasoningEndTime && meta.reasoningStartTime) {
      return formatDuration(meta.reasoningEndTime - meta.reasoningStartTime);
    }

    // 方案B: 使用请求时间戳（降级）
    if (meta.requestEndTime && meta.requestStartTime) {
      return formatDuration(meta.requestEndTime - meta.requestStartTime);
    }
  }

  // 3. 使用估算时间（用于普通 think 节点的回显）
  if (estimatedDurationMs.value !== null) {
    return `~${formatDuration(estimatedDurationMs.value)}`;
  }

  return null;
});

// 估算思考时间（针对非 metadata 节点）
const calculateEstimatedTime = async () => {
  // 如果已有实时时间或正在思考，无需估算
  if (realtimeDurationMs.value !== null || props.isThinking) return;

  const meta = props.generationMeta;
  const tps = meta?.tokensPerSecond;
  const modelId = meta?.modelId;

  // 只有当存在生成速度、模型ID且有内容时才进行估算
  if (!tps || !modelId || !props.rawContent) return;

  try {
    const result = await tokenCalculatorService.calculateTokens(
      props.rawContent,
      modelId
    );
    const tokenCount = result.count;

    if (tokenCount > 0) {
      // 估算耗时 = (Token数 / 每秒Token数) * 1000
      estimatedDurationMs.value = Math.round((tokenCount / tps) * 1000);
    }
  } catch (e) {
    console.warn("[LlmThinkNode] Failed to estimate duration:", e);
  }
};

// 获取预览内容（最后一行非空文本）
const previewContent = ref("");

const computePreview = () => {
  if (!props.rawContent) return "";
  const lines = props.rawContent.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line) return line;
  }
  return "";
};

// 流式时节流更新预览，避免频繁变化撑宽气泡
const updatePreviewThrottled = useThrottleFn(() => {
  previewContent.value = computePreview();
}, 800);

watch(
  [() => props.rawContent, () => props.isThinking],
  ([, thinking]) => {
    if (thinking) {
      updatePreviewThrottled();
    } else {
      // 思考结束立即更新一次最终预览
      previewContent.value = computePreview();
    }
  },
  { immediate: true }
);

const toggleCollapse = () => {
  isCollapsed.value = !isCollapsed.value;
};

const toggleRawView = () => {
  showRaw.value = !showRaw.value;
};

const copyContent = async () => {
  try {
    const textToCopy = showRaw.value
      ? props.rawContent || ""
      : props.rawContent || "";
    await getBrowserClipboard().writeText(textToCopy);
    copied.value = true;
    customMessage.success("内容已复制");
    setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch (error) {
    console.error("[LlmThinkNode] 复制失败:", error);
    customMessage.error("复制失败");
  }
};

let restoringDuration = viewState.restored;
// 监听思考状态和开始时间，启动/停止实时计时器
watch(
  [
    () => props.isThinking,
    () => props.generationMeta?.requestStartTime,
    () => props.generationMeta?.reasoningStartTime,
    () => props.generationMeta?.reasoningActiveSince,
    () => props.generationMeta?.reasoningDurationMs,
  ],
  ([
    thinking,
    requestStartTime,
    reasoningStartTime,
    reasoningActiveSince,
    reasoningDurationMs,
  ]) => {
    const preserveDuration = restoringDuration;
    restoringDuration = false;
    // 1. 确定有效的开始时间
    let startTime: number | undefined;

    // 只有特定的元数据节点才使用传入的 meta 时间
    if (props.ruleId === "reasoning-metadata") {
      startTime =
        reasoningActiveSince || reasoningStartTime || requestStartTime;
    }

    // 如果正在思考且没有确定开始时间（或者是普通节点），使用本地时间
    if (thinking && !startTime) {
      if (!localStartTime.value) {
        localStartTime.value = Date.now();
      }
      startTime = localStartTime.value;
    }

    // 2. 停止逻辑: 思考结束
    if (!thinking) {
      if (timerId.value !== null) {
        clearInterval(timerId.value);
        timerId.value = null;
      }

      if (preserveDuration && realtimeDurationMs.value !== null) return;
      // 思考结束时，计算最终时长
      const meta = props.generationMeta;

      // 只有元数据节点才尝试从 meta 计算最终时长
      if (props.ruleId === "reasoning-metadata") {
        if (meta?.reasoningDurationMs !== undefined) {
          realtimeDurationMs.value = meta.reasoningDurationMs;
        } else if (meta?.reasoningEndTime && meta?.reasoningStartTime) {
          // 场景A: 有完整的 reasoning meta 信息，优先使用
          realtimeDurationMs.value =
            meta.reasoningEndTime - meta.reasoningStartTime;
        } else if (meta?.requestEndTime && meta?.requestStartTime) {
          // 场景B: 有完整的 request meta 信息，降级使用
          realtimeDurationMs.value =
            meta.requestEndTime - meta.requestStartTime;
        } else if (localStartTime.value) {
          realtimeDurationMs.value = Date.now() - localStartTime.value;
        }
      } else if (localStartTime.value) {
        // 普通节点：仅使用本地计时定格
        realtimeDurationMs.value = Date.now() - localStartTime.value;
      } else {
        // 既没有实时计时，也不是 metadata 节点（例如历史记录回显），尝试触发估算
        calculateEstimatedTime();
      }
      return;
    }

    // 3. 启动逻辑: 正在思考且有有效开始时间
    if (thinking && startTime && timerId.value === null) {
      // 恢复思考时从累计时长继续计时，避免把正文阶段算进 reasoning。
      realtimeDurationMs.value = null;
      const effectiveStartTime = startTime;
      const accumulatedDuration = reasoningDurationMs ?? 0;
      const activeSegmentStart = reasoningActiveSince;
      timerId.value = window.setInterval(() => {
        realtimeDurationMs.value =
          accumulatedDuration +
          Math.max(0, Date.now() - (activeSegmentStart || effectiveStartTime));
      }, 100);
    }
  },
  { immediate: true }
);

onMounted(() => {
  if (!viewState.restored) isCollapsed.value = props.collapsedByDefault;
  // 组件挂载时，如果不是思考状态且没有实时时间，尝试估算
  if (!props.isThinking && realtimeDurationMs.value === null) {
    calculateEstimatedTime();
  }
});

onBeforeUnmount(() => {
  // 清理定时器
  if (timerId.value !== null) {
    clearInterval(timerId.value);
  }
});
</script>

<style scoped>
.llm-think-node {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  min-width: 0;
  margin: 0;
}

.llm-think-node:not(.is-collapsed) {
  margin-block: 6px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  overflow: hidden;
}

.llm-think-header {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  min-height: 32px;
  padding: 2px 10px;
  border: 0;
  font: inherit;
  text-align: start;
  line-height: 1.4;
  user-select: none;
  background: var(--el-fill-color-lighter);
  cursor: pointer;
}

.is-collapsed > .llm-think-header {
  min-height: var(--message-summary-height, 26px);
  padding: 0;
  background: transparent;
}

.llm-think-header:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -2px;
  border-radius: 4px;
}

.llm-think-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
  color: var(--think-title-color, var(--el-text-color-primary));
  min-width: 0;
  max-width: 100%;
  flex: 0 0 auto;
  white-space: nowrap;
  overflow: hidden;
}

.llm-think-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  color: inherit;
  transition: transform 0.2s ease;
}

.llm-think-icon.is-expanded {
  transform: rotate(90deg);
}

.llm-think-label {
  font-size: 14px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.is-collapsed > .llm-think-header {
  --think-title-color: var(--el-text-color-secondary);
}

.is-collapsed.is-thinking > .llm-think-header,
.llm-think-header:is(:hover, :focus-visible) {
  --think-title-color: var(--el-color-primary);
}

.llm-think-title .el-tag {
  font-family: "Monaco", "Consolas", monospace;
}

.thinking-time {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
  font-family: "Monaco", "Consolas", monospace;
}

.think-preview {
  flex: 1;
  min-width: 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  mask-image: linear-gradient(
    to right,
    black calc(100% - min(32%, 12rem)),
    transparent
  );
  font-family: "Monaco", "Consolas", monospace;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-inline-end: 6px;
  background: var(--el-fill-color-lighter);
}

.action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background-color: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  transition: all 0.15s cubic-bezier(0.4, 0, 0.2, 1);
  position: relative;
  overflow: hidden;
}

.action-btn::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 6px;
  background-color: var(--el-fill-color);
  opacity: 0;
  transition: opacity 0.15s cubic-bezier(0.4, 0, 0.2, 1);
  z-index: -1;
}

.action-btn:hover:not(:disabled) {
  color: var(--el-color-primary);
  transform: translateY(-1px);
}

.action-btn:hover:not(:disabled)::before {
  opacity: 1;
}

.action-btn:active:not(:disabled) {
  transform: translateY(0);
  transition-duration: 0.05s;
}

.action-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.action-btn-active {
  background-color: var(--el-color-primary);
  color: var(--el-color-white);
}

.action-btn-active::before {
  display: none;
}

.action-btn-active:hover:not(:disabled) {
  background-color: rgba(var(--el-color-primary-rgb), 0.7);
  color: var(--el-color-white);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
}

.llm-think-content {
  grid-column: 1 / -1;
  min-width: 0;
  border-top: 1px solid var(--border-color, rgba(255, 255, 255, 0.05));
  animation: slideDown 0.2s ease;
}

.rendered-content {
  padding: 14px;
}

.raw-content {
  margin: 0;
  padding: 14px;
  font-family: "Monaco", "Consolas", monospace;
  font-size: 13px;
  line-height: 1.6;
  color: var(--el-text-color-primary);
  background: var(--code-block-bg, var(--container-bg));
  white-space: pre-wrap;
  word-wrap: break-word;
  overflow-x: auto;
}

@keyframes slideDown {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* 思考中状态的扫光特效 */
.llm-think-node.is-thinking:not(.is-collapsed) {
  position: relative;
  overflow: hidden;
}

.llm-think-node.is-thinking:not(.is-collapsed)::before {
  content: "";
  position: absolute;
  top: 0;
  left: -100%;
  width: 100%;
  height: 100%;
  background: linear-gradient(
    90deg,
    transparent,
    rgba(64, 158, 255, 0.15) 50%,
    transparent
  );
  animation: shimmer 2s infinite;
  pointer-events: none;
  z-index: 1;
}

@keyframes shimmer {
  0% {
    left: -100%;
  }
  100% {
    left: 100%;
  }
}

/* 思考中指示器 */
.thinking-indicator {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: 8px;
}

.thinking-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--el-color-primary);
  animation: thinkingPulse 1.4s infinite ease-in-out;
}

.thinking-dot:nth-child(1) {
  animation-delay: 0s;
}

.thinking-dot:nth-child(2) {
  animation-delay: 0.2s;
}

.thinking-dot:nth-child(3) {
  animation-delay: 0.4s;
}

.is-collapsed > .llm-think-header .thinking-indicator {
  gap: 3px;
  margin: 0;
}

.is-collapsed > .llm-think-header .thinking-dot {
  width: 3px;
  height: 3px;
}

@keyframes thinkingPulse {
  0%,
  60%,
  100% {
    opacity: 0.3;
    transform: scale(0.8);
  }
  30% {
    opacity: 1;
    transform: scale(1.2);
  }
}

/* 思考中时的边框呼吸效果 */
.llm-think-node.is-thinking:not(.is-collapsed) {
  animation: breathingBorder 2s infinite;
}

@keyframes breathingBorder {
  0%,
  100% {
    border-color: var(--el-color-primary);
    box-shadow: 0 0 10px rgba(64, 158, 255, 0.2);
  }
  50% {
    border-color: var(--el-color-primary-light-3);
    box-shadow: 0 0 20px rgba(64, 158, 255, 0.4);
  }
}

/* 确保内容在扫光效果之上 */
.llm-think-node.is-thinking:not(.is-collapsed) > * {
  position: relative;
  z-index: 2;
}

@media (prefers-reduced-motion: reduce) {
  .llm-think-node.is-thinking:not(.is-collapsed),
  .llm-think-node.is-thinking:not(.is-collapsed)::before,
  .thinking-dot {
    animation: none;
  }
}
</style>
