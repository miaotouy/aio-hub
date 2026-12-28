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
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onDeactivated,
  ref,
  shallowRef,
  useId,
  watch,
} from "vue";
import { useScroll, useThrottleFn } from "@vueuse/core";
import {
  ArrowUp,
  ArrowDown,
  DArrowLeft,
  DArrowRight,
} from "@element-plus/icons-vue";

import type { MessageNavigationPoint } from "../../utils/messagePresentation";

interface Props {
  compact?: boolean;
  points?: MessageNavigationPoint[];
  /** 滚动容器的引用 */
  scrollElement: HTMLElement | null;
  /** 消息总数 */
  messageCount: number;
  /** 当前可视消息索引 (1-based) */
  currentIndex?: number;
  /** 是否有新消息（用于显示徽章） */
  hasNewMessages?: boolean;
}

interface Emits {
  (e: "navigate", nodeId: string): void;
  (e: "scroll-to-top"): void;
  (e: "scroll-to-bottom"): void;
  (e: "scroll-to-next"): void;
  (e: "scroll-to-prev"): void;
  /** 已看到新消息（触底时触发） */
  (e: "seen-new-messages"): void;
}

const props = withDefaults(defineProps<Props>(), {
  hasNewMessages: false,
});

const emit = defineEmits<Emits>();

// 使用 useScroll 追踪滚动状态
const { arrivedState } = useScroll(
  computed(() => props.scrollElement),
  {
    offset: { top: 50, bottom: 50 },
  }
);

// 当前可见的消息索引
const currentMessageIndex = computed(() => {
  // 如果外部传入了准确的索引（通常来自虚拟列表），直接使用
  if (props.currentIndex !== undefined) {
    return props.currentIndex;
  }
  // 降级方案：基于滚动百分比估算
  if (props.messageCount === 0) return 0;
  // 这里暂时无法准确估算，只能返回 0 或基于像素的粗略值，但在 MessageList 场景下通常都有 currentIndex
  return 1;
});

const showNavigator = computed(() => props.messageCount > 0);
const navigatorElement = ref<HTMLElement>();
const track = ref<HTMLElement>();
const pointerInside = ref(false);
const focusInside = ref(false);
const hoveredButton = shallowRef<HTMLButtonElement | null>(null);
const focusedButton = shallowRef<HTMLButtonElement | null>(null);
const previewButton = computed(
  () => hoveredButton.value ?? focusedButton.value
);
const previewPoint = computed(() =>
  props.points?.find(
    (point) => point.id === previewButton.value?.dataset.pointId
  )
);
const previewVisible = ref(false);
const previewId = useId();
let previewTimer: ReturnType<typeof setTimeout> | undefined;
const previewReference = computed(() => {
  const button = previewButton.value;
  return button
    ? {
        getBoundingClientRect: () => button.getBoundingClientRect(),
        contextElement: button,
      }
    : undefined;
});
function pointPreview(point: MessageNavigationPoint) {
  if (props.compact || point.kind === "compression") return point.label;
  const type = {
    user: "用户消息",
    assistant: "助手回复",
    system: "系统消息",
    opening: "开场消息",
  }[point.kind];
  if (
    point.label === type ||
    (point.kind === "assistant" && point.label === "工具调用")
  )
    return point.label;
  return `${type} · ${point.label}`;
}
function hidePreview() {
  clearTimeout(previewTimer);
  previewTimer = undefined;
  previewVisible.value = false;
}
function schedulePreview(button: HTMLButtonElement | null) {
  hidePreview();
  if (button)
    previewTimer = setTimeout(() => {
      previewTimer = undefined;
      const viewport = track.value?.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      previewVisible.value =
        button.isConnected &&
        !!viewport &&
        rect.top >= viewport.top &&
        rect.bottom <= viewport.bottom;
    }, 150);
}
watch(previewButton, schedulePreview);
function scrollTrack() {
  hoveredButton.value = null;
  schedulePreview(focusedButton.value);
}
function revealCurrent(force = false) {
  const container = track.value;
  const button = container?.querySelector<HTMLElement>('[aria-current="step"]');
  if (!container || !button) return;
  const viewport = container.getBoundingClientRect();
  const rect = button.getBoundingClientRect();
  const margin = Math.min(20, container.clientHeight / 4);
  if (
    force ||
    rect.top < viewport.top + margin ||
    rect.bottom > viewport.bottom - margin
  ) {
    container.scrollTop +=
      rect.top - viewport.top - (container.clientHeight - rect.height) / 2;
  }
}
function settleTrack() {
  if (!pointerInside.value && !focusInside.value) {
    hidePreview();
    nextTick(() => revealCurrent(true));
  }
}
function leaveNavigator() {
  pointerInside.value = false;
  hoveredButton.value = null;
  settleTrack();
}
function focusNavigator(event: FocusEvent) {
  focusInside.value = true;
  hoveredButton.value = null;
  focusedButton.value =
    event.target instanceof Element
      ? event.target.closest<HTMLButtonElement>("[data-point-id]")
      : null;
}
function blurNavigator(event: FocusEvent) {
  focusedButton.value = null;
  focusInside.value =
    event.relatedTarget instanceof Node &&
    !!navigatorElement.value?.contains(event.relatedTarget);
  settleTrack();
}
watch(
  [() => props.currentIndex, () => props.points, track],
  () => {
    nextTick(() => {
      if (previewButton.value && !previewButton.value.isConnected) {
        hoveredButton.value = null;
        focusedButton.value = null;
        focusInside.value = !!navigatorElement.value?.contains(
          document.activeElement
        );
        hidePreview();
      }
      if (!pointerInside.value && !focusInside.value) revealCurrent();
    });
  },
  { flush: "post" }
);
onBeforeUnmount(hidePreview);
onDeactivated(() => {
  hidePreview();
  hoveredButton.value = focusedButton.value = null;
  pointerInside.value = focusInside.value = false;
});

// 是否可以向上滚动
const canScrollUp = computed(() => !arrivedState.top);

// 是否可以向下滚动
const canScrollDown = computed(() => !arrivedState.bottom);

// 节流的滚动处理
const handleScrollToTop = useThrottleFn(() => emit("scroll-to-top"), 300);
const handleScrollToBottom = useThrottleFn(() => emit("scroll-to-bottom"), 300);
const handleScrollToNext = useThrottleFn(() => emit("scroll-to-next"), 200);
const handleScrollToPrev = useThrottleFn(() => emit("scroll-to-prev"), 200);

// 监听触底状态，如果当前有新消息标记且触底了，通知外部清除
watch(
  () => arrivedState.bottom,
  (isAtBottom) => {
    if (isAtBottom && props.hasNewMessages) {
      emit("seen-new-messages");
    }
  }
);
</script>

<template>
  <Transition name="slide-left">
    <div
      v-if="showNavigator"
      ref="navigatorElement"
      class="message-navigator chat-navigator chat-scroll-actions"
      :data-mode="compact ? 'compact' : 'full'"
      :class="{ 'is-compact': compact }"
      @pointerenter="pointerInside = true"
      @pointerleave="leaveNavigator"
      @focusin="focusNavigator"
      @focusout="blurNavigator"
      @keydown.esc="hidePreview"
      @wheel.stop
    >
      <!-- 到顶按钮 -->
      <el-tooltip
        :content="canScrollUp ? '跳转到顶部' : '已在顶部'"
        placement="right"
        :show-after="300"
      >
        <button
          type="button"
          class="nav-button nav-button-jump chat-scroll-action"
          data-action="scroll-to-top"
          :aria-label="canScrollUp ? '跳转到顶部' : '已在顶部'"
          :disabled="!canScrollUp"
          :class="{ disabled: !canScrollUp }"
          @click="handleScrollToTop"
        >
          <el-icon :size="14" class="chat-scroll-action-icon">
            <DArrowLeft />
          </el-icon>
        </button>
      </el-tooltip>

      <!-- 向上按钮 -->
      <el-tooltip
        :content="
          canScrollUp
            ? compact
              ? '上一条用户消息 (↑)'
              : '上一条消息 (↑)'
            : '已在顶部'
        "
        placement="right"
        :show-after="300"
      >
        <button
          type="button"
          class="nav-button chat-scroll-action"
          data-action="scroll-to-prev"
          :aria-label="compact ? '上一条用户消息' : '上一条消息'"
          :disabled="!canScrollUp"
          :class="{ disabled: !canScrollUp }"
          @click="handleScrollToPrev"
        >
          <el-icon :size="14">
            <ArrowUp />
          </el-icon>
        </button>
      </el-tooltip>

      <nav
        ref="track"
        class="navigation-points chat-navigator-track"
        :aria-label="compact ? '用户消息与压缩历史导航' : '消息与压缩历史导航'"
        @scroll="scrollTrack"
      >
        <button
          v-for="(point, index) in points"
          :key="point.id"
          type="button"
          class="navigation-point chat-navigator-point"
          data-action="navigate"
          :data-kind="point.kind"
          :data-disabled="
            point.compression?.enabled === false ? 'true' : undefined
          "
          :class="[
            `kind-${point.kind}`,
            {
              active: index + 1 === currentMessageIndex,
              'is-disabled': point.compression?.enabled === false,
            },
          ]"
          :data-point-id="point.id"
          :aria-label="`第 ${index + 1} 项：${pointPreview(point)}`"
          :aria-describedby="
            previewVisible && previewPoint?.id === point.id
              ? previewId
              : undefined
          "
          :aria-current="index + 1 === currentMessageIndex ? 'step' : undefined"
          @pointerenter="
            hoveredButton = $event.currentTarget as HTMLButtonElement
          "
          @pointerleave="hoveredButton = null"
          @click="emit('navigate', point.anchorNodeId)"
        >
          <span aria-hidden="true" />
        </button>
      </nav>
      <el-tooltip
        v-if="previewVisible && previewPoint"
        :visible="true"
        :virtual-ref="previewReference"
        virtual-triggering
        placement="left"
        :enterable="false"
        :persistent="false"
      >
        <template #content>
          <span
            :id="previewId"
            class="navigation-preview chat-navigator-preview"
            >{{ pointPreview(previewPoint) }}</span
          >
        </template>
      </el-tooltip>
      <!-- 消息计数器 -->
      <div class="message-counter chat-navigator-counter">
        <span class="current">{{ currentMessageIndex }}</span>
        <span class="divider">/</span>
        <span class="total">{{ messageCount }}</span>
      </div>

      <!-- 向下按钮 -->
      <el-tooltip
        :content="
          canScrollDown
            ? compact
              ? '下一条用户消息 (↓)'
              : '下一条消息 (↓)'
            : '已在底部'
        "
        placement="right"
        :show-after="300"
      >
        <button
          type="button"
          class="nav-button chat-scroll-action"
          data-action="scroll-to-next"
          :aria-label="compact ? '下一条用户消息' : '下一条消息'"
          :disabled="!canScrollDown"
          :class="{
            disabled: !canScrollDown,
            'has-new-badge': hasNewMessages && canScrollDown,
          }"
          @click="handleScrollToNext"
        >
          <el-icon :size="14">
            <ArrowDown />
          </el-icon>
          <span
            v-if="hasNewMessages && canScrollDown"
            class="new-message-dot"
          ></span>
        </button>
      </el-tooltip>

      <!-- 到底按钮 -->
      <el-tooltip
        :content="canScrollDown ? '跳转到底部' : '已在底部'"
        placement="right"
        :show-after="300"
      >
        <button
          type="button"
          class="nav-button nav-button-jump chat-scroll-action"
          data-action="scroll-to-bottom"
          aria-label="跳转到底部"
          :disabled="!canScrollDown"
          :class="{
            disabled: !canScrollDown,
            'has-new-badge': hasNewMessages && canScrollDown,
          }"
          @click="handleScrollToBottom"
        >
          <el-icon :size="14" class="chat-scroll-action-icon">
            <DArrowRight />
          </el-icon>
          <span
            v-if="hasNewMessages && canScrollDown"
            class="new-message-dot"
          ></span>
        </button>
      </el-tooltip>
    </div>
  </Transition>
</template>

<style scoped>
.navigation-preview {
  display: block;
  max-width: min(24em, 65vw);
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.5;
}
.navigation-points {
  display: flex;
  flex-direction: column;
  gap: var(--chat-navigator-point-gap, 2px);
  max-height: min(45vh, 360px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  pointer-events: auto;
}
.navigation-point {
  display: grid;
  place-items: center;
  border: 0;
  background: transparent;
  cursor: pointer;
  width: 28px;
  flex-shrink: 0;
  min-height: 18px;
  padding: 4px;
  color: var(--chat-navigator-point-color, var(--text-color-light));
  border-radius: var(--chat-navigator-point-radius, 4px);
}
.navigation-point span {
  display: block;
  height: 3px;
  width: 12px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0.45;
  transition: opacity 0.15s;
}
.message-navigator:not(.is-compact) .kind-user span {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.message-navigator:not(.is-compact) .kind-system span {
  width: 6px;
  height: 6px;
  background: transparent;
  border: 1px solid currentColor;
  border-radius: 0;
  transform: rotate(45deg);
}
.navigation-point.kind-compression span {
  width: 14px;
  height: 6px;
  border-block: 2px solid currentColor;
  background: transparent;
  border-radius: 0;
}
.navigation-point.is-disabled span {
  opacity: 0.25;
}
.navigation-point.active {
  color: var(--chat-navigator-active-color, var(--primary-color));
}
.navigation-point.active span {
  opacity: 1;
}
.navigation-point:is(:hover, :focus-visible) {
  background: var(--chat-navigator-point-hover-bg, var(--hover-bg));
  outline: 1px solid var(--chat-navigator-border-color, var(--border-color));
  outline-offset: -1px;
}
.navigation-point:is(:hover, :focus-visible) span {
  opacity: 1;
}
.navigation-point.is-disabled:is(.active, :hover, :focus-visible) span {
  opacity: 0.55;
}
.message-navigator:not(:hover, :focus-within) {
  pointer-events: none;
}
.message-navigator:not(:hover, :focus-within)
  :is(.nav-button, .message-counter) {
  visibility: hidden;
}
.message-navigator:not(:hover, :focus-within) .navigation-points {
  scrollbar-color: transparent transparent;
}
.message-navigator:is(:hover, :focus-within) {
  background: var(--chat-navigator-bg, var(--card-bg));
  border-color: var(--chat-navigator-border-color, var(--border-color));
  backdrop-filter: blur(var(--ui-blur));
}

.message-navigator {
  position: absolute;
  width: 42px;
  box-sizing: border-box;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 20;

  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--chat-navigator-gap, 6px);
  padding: var(--chat-navigator-padding, 8px 6px);

  border: var(--border-width) solid transparent;
  border-radius: var(--chat-navigator-radius, 16px);
  background: transparent;

  user-select: none;

  /* 平滑过渡 */
  transition:
    background-color 0.2s,
    border-color 0.2s;
  contain: layout style;
}

/* 导航按钮 */
.nav-button {
  position: relative;
  border: 0;
  padding: 0;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--chat-scroll-action-radius, 6px);
  background: var(--chat-scroll-action-bg, var(--el-fill-color-light));
  color: var(--chat-scroll-action-color, var(--text-color-primary));
  cursor: pointer;
  transition: all 0.2s ease;
}

.nav-button:hover:not(.disabled) {
  background: var(--chat-scroll-action-hover-bg, var(--primary-color));
  color: var(--chat-scroll-action-hover-color, white);
  transform: scale(1.05);
}

.nav-button:active:not(.disabled) {
  transform: scale(0.95);
}

.nav-button.disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

/* 跳转按钮样式 */
.nav-button-jump {
  background: var(--chat-scroll-action-jump-bg, var(--el-fill-color));
  border: var(--border-width) solid
    var(--chat-scroll-action-border-color, var(--border-color));
}

.nav-button-jump:hover:not(.disabled) {
  background: var(--chat-scroll-action-hover-bg, var(--primary-color));
  border-color: var(
    --chat-scroll-action-hover-border-color,
    var(--primary-color)
  );
  color: var(--chat-scroll-action-hover-color, white);
}

.chat-scroll-action-icon {
  transform: rotate(var(--chat-scroll-action-jump-icon-angle, 90deg));
}

/* 新消息圆点 */
.new-message-dot {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 6px;
  height: 6px;
  background: var(--chat-navigator-unread-color, var(--el-color-danger));
  border-radius: 50%;
  border: 1.5px solid var(--el-bg-color);
  animation: pulse-dot 2s infinite;
}

@keyframes pulse-dot {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.7;
    transform: scale(1.1);
  }
}

/* 消息计数器 */
.message-counter {
  display: flex;
  align-items: baseline;
  gap: 1px;
  font-size: 11px;
  color: var(--text-color-secondary);
  font-variant-numeric: tabular-nums;
}

.message-counter .current {
  color: var(--primary-color);
  font-weight: 600;
}

.message-counter .divider {
  opacity: 0.5;
}

.message-counter .total {
  font-size: 10px;
}

/* 过渡动画 */
.slide-left-enter-active,
.slide-left-leave-active {
  transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}

.slide-left-enter-from,
.slide-left-leave-to {
  opacity: 0;
  transform: translateY(-50%) translateX(-20px);
}

.slide-left-enter-to,
.slide-left-leave-from {
  opacity: 1;
  transform: translateY(-50%) translateX(0);
}
</style>
