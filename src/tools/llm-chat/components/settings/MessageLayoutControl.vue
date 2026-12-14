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
      <ElRadio
        v-for="style in ['card', 'bubble']"
        :key="style"
        :value="style"
        :class="style"
      >
        <span class="sample" aria-hidden="true"><i /><i /></span
        >{{ style === "bubble" ? "气泡" : "卡片" }}
      </ElRadio>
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
.message-layout-controls :deep(.el-radio) {
  height: auto;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 8px 12px;
  margin-right: 10px;
}
.message-layout-controls :deep(.el-radio.is-checked) {
  border-color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 8%, transparent);
}
.message-layout-controls :deep(.el-radio__label) {
  display: flex;
  align-items: center;
  gap: 10px;
}
.sample {
  display: grid;
  gap: 4px;
  width: 50px;
}
.sample i {
  background: color-mix(in srgb, var(--text-color) 22%, transparent);
  height: 10px;
  border-radius: 3px;
}
.sample i:first-child {
  background: color-mix(in srgb, var(--el-color-primary) 55%, transparent);
}
.bubble .sample i {
  width: 70%;
  border-radius: 6px;
}
.bubble .sample i:first-child {
  justify-self: end;
  width: 52%;
}
</style>
