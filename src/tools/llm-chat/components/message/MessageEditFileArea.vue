<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useChatFileInteraction } from "@/composables/useFileInteraction";
import type { Asset } from "@/types/asset-management";

const props = defineProps<{
  handlePaths: (paths: string[]) => Promise<void>;
  handleAssets: (assets: Asset[]) => void;
}>();

const editArea = ref<HTMLElement>();
const { isDraggingOver, isProcessing, isPasting } = useChatFileInteraction({
  element: editArea,
  onPaths: props.handlePaths,
  onAssets: props.handleAssets,
});

defineExpose({
  isProcessing: computed(() => isProcessing.value || isPasting.value),
});
</script>

<template>
  <div ref="editArea" :class="{ 'is-dragging': isDraggingOver }">
    <slot />
  </div>
</template>
