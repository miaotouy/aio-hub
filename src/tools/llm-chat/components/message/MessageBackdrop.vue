<script setup lang="ts">
import { ref } from "vue";
import { useResizeObserver } from "@vueuse/core";

const surface = ref<HTMLElement | null>(null);
const slices = ref(1);
// 长回复分片模糊，避免超过 WebView 的纹理尺寸上限。
const sliceHeight = 2000;
useResizeObserver(surface, ([entry]) => {
  slices.value = Math.max(1, Math.ceil(entry.contentRect.height / sliceHeight));
});
</script>

<template>
  <div ref="surface" class="message-background-container" aria-hidden="true">
    <div
      v-for="index in slices"
      :key="index"
      class="message-background-slice"
      :style="{
        top: (index - 1) * sliceHeight + 'px',
        height: index < slices ? sliceHeight + 'px' : undefined,
      }"
    />
  </div>
</template>

<style scoped>
.message-background-container {
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
  border-radius: inherit;
}
.message-background-slice {
  position: absolute;
  inset: 0;
  background-color: var(--chat-message-bg, var(--card-bg));
  backdrop-filter: blur(var(--message-backdrop-blur, var(--ui-blur)));
}
.message-background-slice:first-child {
  border-top-left-radius: inherit;
  border-top-right-radius: inherit;
}
.message-background-slice:last-child {
  border-bottom-left-radius: inherit;
  border-bottom-right-radius: inherit;
}
</style>
