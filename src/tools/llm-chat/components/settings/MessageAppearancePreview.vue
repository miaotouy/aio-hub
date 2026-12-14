<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import type { ChatSettings } from "@/shared/chat/types/settings";
const props = defineProps<{ prefs: ChatSettings["uiPreferences"] }>();
const layout = computed(() => props.prefs.bubbleLayout);
const bubbles = computed(() => layout.value.mode === "bubble");
const external = computed(
  () => bubbles.value && layout.value.avatarPlacement === "outside"
);
const headerOut = computed(
  () => bubbles.value && layout.value.headerPlacement === "outside"
);
const samples = [
  { name: "我", text: "明天去哪里散步？", user: true },
  {
    name: "助手",
    text: "去河边吧，沿着栈道走到旧车站。那边有家新开的书店，正好进去坐坐。",
    user: false,
  },
];
</script>
<template>
  <div class="preview" aria-label="消息外观预览">
    <div
      v-for="sample in samples"
      :key="sample.name"
      class="sample-row"
      :class="{
        right:
          bubbles &&
          (sample.user ? layout.userAlign : layout.assistantAlign) === 'right',
        user: sample.user,
      }"
      :style="{ gap: layout.avatarGap + 'px' }"
    >
      <span
        v-if="prefs.showAvatar && external"
        class="face"
        :style="{ width: layout.avatarSize + 'px' }"
        >{{ sample.name[0] }}</span
      >
      <div
        class="stack"
        :style="{
          width: bubbles ? 'fit-content' : '100%',
          maxWidth: bubbles
            ? 'min(' +
              layout.maxWidthPercent +
              '%, ' +
              layout.maxWidthPx +
              'px)'
            : '100%',
        }"
      >
        <div
          class="meta"
          :class="{ outside: headerOut }"
          :style="{ marginBottom: headerOut ? layout.headerGap + 'px' : '4px' }"
        >
          <span v-if="prefs.showAvatar && !external" class="face">{{
            sample.name[0]
          }}</span
          >{{ sample.name
          }}<small v-if="prefs.showModelInfo && !sample.user">示例模型</small
          ><small v-if="prefs.showTimestamp">10:24</small>
        </div>
        <div
          class="sample-text"
          :style="{
            fontSize: prefs.fontSize + 'px',
            letterSpacing: prefs.letterSpacing + 'px',
            lineHeight: prefs.lineHeight,
          }"
        >
          {{ sample.text }}
        </div>
      </div>
    </div>
  </div>
</template>
<style scoped>
.preview {
  --radius: v-bind("bubbles ? layout.borderRadius+'px' : '6px'");
  display: grid;
  gap: 10px;
  padding: 14px;
  background: var(--sidebar-bg);
  border: 1px solid var(--border-color);
  border-radius: 10px;
}
.sample-row {
  display: flex;
  align-items: flex-start;
  --sample: var(--card-bg);
}
.sample-row.user {
  --sample: color-mix(in srgb, var(--el-color-primary) 12%, var(--card-bg));
}
.right {
  flex-direction: row-reverse;
}
.stack {
  min-width: 0;
  overflow-wrap: anywhere;
}
.stack:not(:has(.outside)),
.outside + .sample-text {
  border-radius: var(--radius);
  background: var(--sample);
  padding: 9px 14px;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  align-items: center;
  font-size: 12px;
  font-weight: 600;
}
.right .meta.outside {
  justify-content: flex-end;
}
.meta small {
  font-weight: 400;
  color: var(--text-color-secondary);
}
.face {
  display: grid;
  place-items: center;
  width: 22px;
  aspect-ratio: 1;
  flex: none;
  border-radius: 50%;
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 15%, transparent);
  font-size: 12px;
}
</style>
