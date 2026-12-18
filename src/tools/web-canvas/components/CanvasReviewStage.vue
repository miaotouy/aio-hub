<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useElementSize } from "@vueuse/core";
import type { CanvasFileState } from "@/shared/canvas/files";
import CanvasRevisionFrame from "./CanvasRevisionFrame.vue";

const props = defineProps<{
  state: CanvasFileState;
  canvasId: string;
  mode: "project" | "both" | "draft";
  viewport: number;
}>();
const emit = defineEmits<{ paintable: []; failed: [] }>();
const loadedProject = ref(false);
watch(
  () => props.mode,
  (mode) => {
    if (mode !== "draft") loadedProject.value = true;
  },
  { immediate: true }
);
const stage = ref<HTMLElement>();
const { width, height } = useElementSize(stage);
const projectRevision = computed(
  () => props.state.projectRevision ?? props.state.revision
);
const split = computed(() => props.mode === "both");
const stacked = computed(() => split.value && width.value < 620);
// Use the whole stage as the responsive viewport, even when each pane has only half the room.
const frameStyle = computed(() => {
  if (!width.value || !height.value) return;
  const w = split.value && !stacked.value ? (width.value - 1) / 2 : width.value;
  const h =
    (stacked.value ? (height.value - 1) / 2 : height.value) -
    (split.value ? 30 : 0);
  const target = props.viewport || width.value;
  const scale = Math.min(1, w / target);
  return {
    width: `${target}px`,
    height: `${Math.max(1, Math.floor(h / scale))}px`,
    transform: `scale(${scale})`,
  };
});
</script>
<template>
  <div ref="stage" class="stage" :class="{ split, stacked }">
    <section
      v-if="loadedProject"
      class="pane project"
      :inert="mode === 'draft'"
      aria-label="已保存项目"
    >
      <header v-if="split">已保存项目</header>
      <div class="screen" :style="frameStyle">
        <CanvasRevisionFrame
          :key="projectRevision"
          project
          :state="state"
          :canvas-id="canvasId"
          :revision="projectRevision"
        />
      </div>
    </section>
    <section class="pane draft" :inert="mode === 'project'" aria-label="工作稿">
      <header v-if="split">工作稿</header>
      <div class="screen" :style="frameStyle">
        <CanvasRevisionFrame
          :key="state.revision"
          :state="state"
          :canvas-id="canvasId"
          :revision="state.revision"
          @paintable="emit('paintable')"
          @failed="emit('failed')"
        />
      </div>
    </section>
  </div>
</template>
<style scoped>
.stage {
  position: relative;
  display: flex;
  gap: 1px;
  min-height: 0;
  flex: 1;
  overflow: hidden;
  background: var(--border-color);
}
.stacked {
  flex-direction: column;
}
.pane {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--container-bg);
}
.pane[inert] {
  position: absolute;
  inset: 0;
  visibility: hidden;
}
header {
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--sidebar-bg);
  color: var(--text-secondary);
  font-size: 12px;
}
.draft header {
  color: var(--el-color-primary);
}
.screen {
  width: 100%;
  height: 100%;
  position: absolute;
  left: 50%;
  translate: -50% 0;
  transform-origin: top center;
}
</style>
