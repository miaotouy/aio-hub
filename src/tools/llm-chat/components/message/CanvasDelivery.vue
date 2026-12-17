<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from "vue";
import { PanelsTopLeft } from "lucide-vue-next";
import { useCanvasStateConsumer } from "@/tools/web-canvas/composables/useCanvasStateConsumer";
const Review = defineAsyncComponent(
  () => import("@/tools/web-canvas/components/CanvasDraftReview.vue")
);
const props = defineProps<{ canvasId: string; draftId: string }>();
const { draft, error, refresh } = useCanvasStateConsumer(() => props.canvasId);
const open = ref(false);
const current = computed(() =>
  draft.value?.id === props.draftId ? draft.value : undefined
);
</script>
<template>
  <div v-if="error || current" class="canvas-delivery">
    <PanelsTopLeft :size="17" />
    <template v-if="error"
      ><span>{{ error }}</span
      ><el-button text size="small" @click="refresh">刷新</el-button></template
    >
    <template v-else-if="current">
      <span
        >画布工作稿 · {{ current.paths.length }} 个文件<span
          v-if="current.conflicts.length"
        >
          · 需要合并</span
        ></span
      >
      <el-button type="primary" plain size="small" @click="open = true">{{
        current.status === "ready" ? "审查改动" : "查看进度"
      }}</el-button>
      <Review
        v-if="open"
        v-model="open"
        :canvas-id="canvasId"
        :draft-id="draftId"
      />
    </template>
  </div>
</template>
<style scoped>
.canvas-delivery {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
  padding: 8px 12px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--card-bg);
  color: var(--text-color);
  font-size: 13px;
}
.canvas-delivery > span {
  flex: 1;
  overflow-wrap: anywhere;
}
</style>
