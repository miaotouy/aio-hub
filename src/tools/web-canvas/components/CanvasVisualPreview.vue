<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import CanvasRevisionFrame from "./CanvasRevisionFrame.vue";
const props = defineProps<{
  canvasId: string;
  revision: string;
  width: number;
  height: number;
}>();
const emit = defineEmits<{
  paintable: [];
  ready: [payload: { height: number; warnings: string[] }];
  failed: [message: string];
}>();
</script>
<template>
  <div
    :style="{ width: `${width}px`, height: `${height}px`, overflow: 'hidden' }"
  >
    <CanvasRevisionFrame
      :key="[canvasId, revision, width, height].join(':')"
      capture
      :canvas-id="canvasId"
      :revision="revision"
      @paintable="emit('paintable')"
      @ready="emit('ready', { height: props.height, warnings: $event })"
      @failed="emit('failed', $event)"
    />
  </div>
</template>
