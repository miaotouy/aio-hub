<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<script setup lang="ts">
import { computed } from "vue";
import { ElRadio, ElRadioGroup, ElSwitch } from "element-plus";
import type { BubbleLayoutConfig } from "@/shared/chat/types/settings";

const layout = defineModel<BubbleLayoutConfig>({ required: true });
const mode = computed({
  get: () => layout.value.mode,
  set: (mode: BubbleLayoutConfig["mode"]) => {
    layout.value = { ...layout.value, mode };
  },
});
const continuous = computed({
  get: () => layout.value.continuous,
  set: (continuous: boolean) => {
    layout.value = { ...layout.value, continuous };
  },
});
</script>
<template>
  <div class="message-layout-controls">
    <ElRadioGroup v-model="mode" aria-label="消息布局">
      <ElRadio value="card">卡片</ElRadio>
      <ElRadio value="bubble">气泡</ElRadio>
    </ElRadioGroup>
    <ElSwitch
      v-model="continuous"
      active-text="连续紧凑"
      aria-label="连续紧凑"
    />
  </div>
</template>
<style scoped>
.message-layout-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 28px;
}
</style>
