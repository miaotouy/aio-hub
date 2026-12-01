<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ChevronRight, Loader2 } from "lucide-vue-next";
import type { MessageProcessSlot } from "../../utils/messageProcesses";

const props = defineProps<{ process: MessageProcessSlot }>();
const emit = defineEmits<{ toggle: [element: HTMLElement] }>();
const viewport = ref<HTMLElement>();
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
function resize() {
  const el = viewport.value;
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
  [viewport, content],
  async () => {
    observer?.disconnect();
    if (!viewport.value || !content.value) return;
    following.value = !!props.process.active;
    await nextTick();
    const el = viewport.value;
    if (!el || !content.value) return;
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
  <section class="message-process" :class="{ 'is-expanded': process.expanded }">
    <button
      type="button"
      class="process-toggle"
      :aria-expanded="!!process.expanded"
      :aria-controls="process.bounded ? contentId : undefined"
      :disabled="process.kind === 'turn' && process.active"
      @click="emit('toggle', $event.currentTarget as HTMLElement)"
    >
      <ChevronRight class="process-chevron" :size="14" />
      <Loader2 v-if="process.active" class="process-spinner" :size="14" />
      <span>{{ process.title }}</span>
    </button>
    <div
      v-if="process.bounded && process.expanded"
      :id="contentId"
      ref="viewport"
      class="process-viewport"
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
      <div ref="content" class="process-steps"><slot /></div>
    </div>
  </section>
</template>

<style scoped>
.message-process {
  min-width: 0;
}
.process-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: var(--message-summary-height, 26px);
  padding: 3px 0;
  border: 0;
  background: transparent;
  color: var(--text-color-light);
  font: inherit;
  font-size: 12px;
  text-align: start;
  cursor: pointer;
}
.process-toggle:hover {
  color: var(--text-color);
}
.process-toggle:disabled {
  cursor: default;
}
.process-toggle:focus-visible {
  outline: 1px solid var(--primary-color);
  outline-offset: 2px;
}
.process-toggle span {
  overflow-wrap: anywhere;
}
.process-chevron {
  flex-shrink: 0;
}
.is-expanded > .process-toggle .process-chevron {
  transform: rotate(90deg);
}
.process-spinner {
  flex-shrink: 0;
  animation: process-spin 1s linear infinite;
}
.process-viewport {
  max-height: min(400px, 50vh);
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior-y: auto;
  scrollbar-gutter: stable;
  margin-top: 6px;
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
.has-above {
  --fade-top: 12px;
}
.has-below {
  --fade-bottom: 12px;
}
.process-steps {
  border-inline-start: 1px solid var(--border-color);
  margin-inline-start: 6px;
  padding: 0 8px 8px 12px;
}
.process-steps :deep(.process-step + .process-step) {
  margin-top: 10px;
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
@keyframes process-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .process-spinner {
    animation: none;
  }
}
</style>
