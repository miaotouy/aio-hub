<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { SidebarPortraitSettings } from "@/shared/chat/types/settings";
const props = defineProps<{
  config: SidebarPortraitSettings;
  src: string;
  editing?: boolean;
}>();
const emit = defineEmits<{
  adjust: [patch: Partial<SidebarPortraitSettings>];
}>();
const failed = ref(false);
const anchor = computed(() => props.config.align + " " + props.config.vertical);
const mask = computed(() =>
  props.config.fade
    ? "linear-gradient(to bottom, black " +
      (100 - props.config.fade) +
      "%, transparent)"
    : undefined
);
let drag:
  | { pointer: number; x: number; y: number; startX: number; startY: number }
  | undefined;
watch(
  () => [props.src, props.editing],
  () => {
    drag = undefined;
    failed.value = false;
  }
);
function start(event: PointerEvent) {
  if (!props.editing || event.button !== 0 || !event.isPrimary) return;
  const el = event.currentTarget as HTMLElement;
  el.setPointerCapture(event.pointerId);
  drag = {
    pointer: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    startX: props.config.x,
    startY: props.config.y,
  };
}
function stop() {
  drag = undefined;
}
const offset = (n: number) => Math.min(100, Math.max(-100, Math.round(n)));
function move(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointer) return;
  const el = event.currentTarget as HTMLElement;
  const rect = el.getBoundingClientRect();
  emit("adjust", {
    x: offset(drag.startX + (100 * (event.clientX - drag.x)) / rect.width),
    y: offset(drag.startY + (100 * (event.clientY - drag.y)) / rect.height),
  });
}
function zoom(event: WheelEvent) {
  if (!props.editing || !event.deltaY) return;
  event.preventDefault();
  emit("adjust", {
    scale: Math.max(
      20,
      Math.min(400, props.config.scale - Math.sign(event.deltaY) * 5)
    ),
  });
}
</script>
<template>
  <div
    :class="{ editing, failed }"
    class="portrait chat-pane-portrait"
    :data-position="config.order"
    @pointerdown="start"
    @pointermove="move"
    @lostpointercapture="stop"
    @wheel="zoom"
  >
    <span v-if="failed">立绘加载失败，请在聊天工作区重新选图</span>
    <img
      v-else
      class="chat-pane-portrait-image"
      :key="src"
      :src="src"
      alt=""
      draggable="false"
      @error="failed = true"
      :style="{
        '--_portrait-config-anchor': anchor,
        '--_portrait-config-transform':
          'translate(' +
          config.x +
          '%,' +
          config.y +
          '%) scale(' +
          config.scale / 100 +
          ')',
        '--_portrait-config-opacity': config.opacity / 100,
      }"
    />
  </div>
</template>
<style scoped>
.chat-pane-portrait {
  position: relative;
  overflow: hidden;
  min-height: 0;
  mask-image: var(--chat-pane-portrait-mask, v-bind(mask));
  background: var(--chat-pane-portrait-bg, transparent);
  border-radius: var(--chat-pane-portrait-radius, 0);
  user-select: none;
}
.chat-pane-portrait.failed {
  flex-basis: auto;
  mask-image: none;
  font-size: 12px;
  color: var(--text-color-secondary);
  text-align: center;
}
.chat-pane-portrait.editing {
  cursor: grab;
  touch-action: none;
}
.chat-pane-portrait.editing:active {
  cursor: grabbing;
}
.chat-pane-portrait-image {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: var(--chat-pane-portrait-fit, contain);
  object-position: var(
    --chat-pane-portrait-anchor,
    var(--_portrait-config-anchor)
  );
  transform-origin: var(
    --chat-pane-portrait-anchor,
    var(--_portrait-config-anchor)
  );
  transform: var(
    --chat-pane-portrait-transform,
    var(--_portrait-config-transform)
  );
  opacity: var(--chat-pane-portrait-opacity, var(--_portrait-config-opacity));
  pointer-events: none;
}
</style>
