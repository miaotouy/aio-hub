<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ChevronRight, Layers, Loader2 } from "lucide-vue-next";
import type { MessageProcessSlot } from "../../utils/messageProcesses";
import { provideProcessStepViewport } from "../../composables/ui/useProcessStepViewport";
import ToolDuration from "./ToolDuration.vue";

const props = defineProps<{ process: MessageProcessSlot }>();
const emit = defineEmits<{ toggle: [element: HTMLElement] }>();
const viewport = ref<HTMLElement>();
provideProcessStepViewport(viewport);
const content = ref<HTMLElement>();
const following = ref(false);
const top = ref(false);
const bottom = ref(false);
const contentId = computed(() => `chat-${props.process.id}`);
let observer: ResizeObserver | undefined;

function measure() {
  const el = viewport.value;
  if (!el) return;
  top.value = el.scrollTop > 1;
  bottom.value = el.scrollHeight - el.clientHeight - el.scrollTop > 1;
}
function scroll() {
  const el = viewport.value;
  if (!el) return;
  following.value = el.scrollHeight - el.clientHeight - el.scrollTop < 12;
  measure();
}
// Keep the live viewport from shrinking between the preview and its receipt.
// After a click, let disclosure transitions settle at their natural height
// until the group is reopened or becomes active again.
const liveHeight = ref<number | null>(0);
watch(
  () => props.process.active && props.process.expanded,
  () => {
    liveHeight.value = 0;
  }
);
function resize(entries: ResizeObserverEntry[]) {
  const el = viewport.value;
  if (
    liveHeight.value !== null &&
    props.process.active &&
    props.process.expanded
  ) {
    for (const entry of entries) {
      if (entry.target === el)
        liveHeight.value = Math.max(liveHeight.value, entry.contentRect.height);
    }
  }
  if (el && props.process.active && following.value)
    el.scrollTop = el.scrollHeight;
  measure();
}
function wheel(event: WheelEvent) {
  if (event.ctrlKey || !event.deltaY) return;
  const el = viewport.value;
  following.value =
    !!el &&
    event.deltaY > 0 &&
    el.scrollHeight - el.clientHeight - el.scrollTop < 12;
}
function keydown(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    (event.target instanceof Element &&
      event.target.closest(
        "input,textarea,select,button,[contenteditable=true],.cm-editor"
      ))
  )
    return;
  const up =
    ["ArrowUp", "PageUp", "Home"].includes(event.key) ||
    (event.key === " " && event.shiftKey);
  const down =
    ["ArrowDown", "PageDown", "End"].includes(event.key) ||
    (event.key === " " && !event.shiftKey);
  const el = viewport.value;
  if (!el || (!up && !down)) return;
  const distance = el.scrollHeight - el.clientHeight - el.scrollTop;
  following.value = down && distance < 12;
  if ((up && el.scrollTop > 0) || (down && distance > 1))
    event.stopPropagation();
}
watch(
  [viewport, content, () => props.process.expanded],
  async () => {
    observer?.disconnect();
    if (!props.process.expanded || !viewport.value || !content.value) return;
    following.value = !!props.process.active;
    await nextTick();
    const el = viewport.value;
    if (!props.process.expanded || !el || !content.value) return;
    el.scrollTop = props.process.active ? el.scrollHeight : 0;
    observer = new ResizeObserver(resize);
    observer.observe(el);
    observer.observe(content.value);
    measure();
  },
  { flush: "post" }
);
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <section
    class="message-process chat-message-process"
    :data-kind="process.kind"
    :data-state="process.expanded ? 'expanded' : 'collapsed'"
    :data-active="process.active ? 'true' : undefined"
    :class="{
      'is-expanded': process.expanded,
      'is-bounded': process.bounded,
      'is-active': process.active,
    }"
  >
    <button
      type="button"
      class="process-toggle chat-message-process-header"
      data-action="toggle-process"
      :aria-expanded="!!process.expanded"
      :aria-controls="process.bounded ? contentId : undefined"
      @click="emit('toggle', $event.currentTarget as HTMLElement)"
    >
      <Loader2 v-if="process.spinning" class="process-spinner" :size="13" />
      <Layers
        v-else-if="process.kind === 'process'"
        class="process-kind-icon"
        :size="13"
      />
      <span class="process-title" :title="process.title">{{
        process.title
      }}</span>
      <ToolDuration
        v-if="process.runningCalls"
        :calls="process.runningCalls"
        title="执行中工具的耗时合计"
      />
      <ChevronRight class="process-chevron" :size="13" />
    </button>
    <div
      v-if="process.bounded && (process.expanded || process.active)"
      v-show="process.expanded"
      :id="contentId"
      ref="viewport"
      class="process-viewport chat-message-process-viewport"
      :style="liveHeight ? { '--live-height': liveHeight + 'px' } : undefined"
      @click.capture="liveHeight = null"
      :class="{ 'has-above': top, 'has-below': bottom }"
      tabindex="0"
      role="region"
      :aria-label="process.title"
      @scroll.passive="scroll"
      @wheel.passive="wheel"
      @touchstart.passive="following = false"
      @pointerdown="following = false"
      @keydown="keydown"
    >
      <div ref="content" class="process-steps chat-message-process-content">
        <slot />
      </div>
    </div>
  </section>
</template>

<style scoped>
.message-process {
  min-width: 0;
}
.message-process.is-expanded.is-bounded {
  padding-bottom: var(--chat-message-process-padding-bottom, 6px);
  border-bottom: var(
    --chat-message-process-border-bottom,
    1px solid color-mix(in srgb, var(--text-color) 8%, transparent)
  );
}
.process-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--chat-message-process-header-gap, 6px);
  max-width: 100%;
  min-height: 24px;
  padding: var(--chat-message-process-header-padding, 2px 0);
  border: var(--chat-message-process-header-border, 0);
  border-radius: var(--chat-message-process-header-radius, 4px);
  background: var(--chat-message-process-header-bg, transparent);
  color: var(--chat-message-process-header-color, var(--text-color-light));
  font: inherit;
  font-size: 12.5px;
  line-height: 1.4;
  text-align: start;
  cursor: pointer;
}
.process-toggle:hover,
.process-toggle:focus-visible {
  color: var(--chat-message-process-header-hover-color, var(--text-color));
}
.process-toggle:focus-visible {
  outline: 1px solid var(--primary-color);
  outline-offset: 2px;
}
.process-title {
  overflow-wrap: anywhere;
}
.is-active > .process-toggle .process-title {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.process-kind-icon,
.process-chevron,
.process-spinner {
  flex-shrink: 0;
}
.process-chevron {
  opacity: 0.72;
  transition: transform 0.16s ease;
}
.is-expanded > .process-toggle .process-chevron {
  transform: rotate(90deg);
}
.process-spinner {
  color: var(--primary-color);
  animation: process-spin 1s linear infinite;
}
.process-viewport {
  --process-limit: min(400px, 50vh);
  max-height: var(--process-limit);
  min-height: min(var(--live-height, 0px), var(--process-limit));
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior-y: auto;
  scrollbar-gutter: stable;
  margin-top: var(--chat-message-process-content-gap, 4px);
  --fade-top: 0px;
  --fade-bottom: 0px;
  mask-image: linear-gradient(
    to bottom,
    transparent,
    black var(--fade-top),
    black calc(100% - var(--fade-bottom)),
    transparent
  );
}
.process-viewport::-webkit-scrollbar {
  width: 5px;
}
.process-viewport::-webkit-scrollbar-track {
  background: transparent;
}
.process-viewport::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: 999px;
  transition: background-color 0.2s ease;
}
.process-viewport:is(:hover, :focus-within)::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb-color);
}
.process-viewport::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover-color);
}
.has-above {
  --fade-top: 18px;
}
.has-below {
  --fade-bottom: 18px;
}
.process-steps {
  border-inline-start: var(
    --chat-message-process-content-border,
    1px solid color-mix(in srgb, var(--text-color) 16%, transparent)
  );
  margin-inline-start: var(--chat-message-process-content-indent, 5px);
  padding: var(--chat-message-process-content-padding, 2px 8px 4px 12px);
}
.process-steps :deep(.process-step + .process-step) {
  margin-top: 6px;
}
.process-steps :deep(.process-step > .message-body) {
  width: 100%;
  max-width: 100%;
  min-height: 0;
}
.process-steps :deep(.process-step::before) {
  display: none;
}
.process-steps :deep(.process-step > .message-body > .segment-surface) {
  width: 100%;
}
.process-steps
  :deep(.process-step > .message-body > .segment-surface > .segment-content) {
  margin-top: 0;
}
.process-steps :deep(.llm-think-node.is-collapsed > .llm-think-header) {
  min-height: 24px;
  gap: var(--chat-message-thinking-header-gap, 8px);
}
.process-steps :deep(.llm-think-node.is-collapsed .llm-think-title) {
  gap: 6px;
  font-weight: 400;
}
.process-steps :deep(.llm-think-node .llm-think-label) {
  font-size: 12.5px;
  line-height: 1.4;
}
.process-steps :deep(.llm-think-node.is-collapsed .llm-think-icon) {
  order: 10;
  opacity: 0.72;
}
.process-steps :deep(.llm-think-node.is-collapsed .llm-think-icon svg) {
  width: 13px;
  height: 13px;
}
.process-steps :deep(.llm-think-node.is-collapsed .thinking-time) {
  font-size: 11.5px;
  font-family: inherit;
}
.process-steps :deep(.llm-think-node.is-collapsed .think-preview) {
  font-size: 11.5px;
  font-family: inherit;
  opacity: 0.72;
}
@keyframes process-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .process-chevron {
    transition: none;
  }
  .process-spinner {
    animation: none;
  }
}
</style>
