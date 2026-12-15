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
    class="portrait"
    @pointerdown="start"
    @pointermove="move"
    @lostpointercapture="stop"
    @wheel="zoom"
  >
    <span v-if="failed">立绘加载失败，请在聊天工作区重新选图</span>
    <img
      v-else
      :key="src"
      :src="src"
      alt=""
      draggable="false"
      @error="failed = true"
      :style="{
        objectPosition: anchor,
        transformOrigin: anchor,
        transform:
          'translate(' +
          config.x +
          '%,' +
          config.y +
          '%) scale(' +
          config.scale / 100 +
          ')',
        opacity: config.opacity / 100,
      }"
    />
  </div>
</template>
<style scoped>
.portrait {
  position: relative;
  overflow: hidden;
  min-height: 0;
  mask-image: v-bind(mask);
  user-select: none;
}
.portrait.failed {
  flex-basis: auto !important;
  mask-image: none;
  font-size: 12px;
  color: var(--text-color-secondary);
  text-align: center;
}
.portrait.editing {
  cursor: grab;
  touch-action: none;
}
.portrait.editing:active {
  cursor: grabbing;
}
.portrait img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
}
</style>
