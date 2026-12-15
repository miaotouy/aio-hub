<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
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
const collapsed = ref(false);
const scenario = ref<"对话" | "连续回复" | "系统消息">("对话");
const scenarios = computed(() =>
  bubbles.value
    ? (["对话", "连续回复", "系统消息"] as const)
    : (["对话", "连续回复"] as const)
);
watch(
  [() => layout.value.continuous, () => props.prefs.autoCollapseTurnProcess],
  () => {
    scenario.value = "连续回复";
  }
);
watch(
  [() => layout.value.systemAlign, () => layout.value.systemMaxWidthPercent],
  () => {
    if (bubbles.value) scenario.value = "系统消息";
  }
);
watch(
  [
    () => layout.value.mode,
    () => layout.value.userAlign,
    () => layout.value.assistantAlign,
    () => layout.value.avatarPlacement,
    () => props.prefs.showAvatar,
    () => layout.value.avatarSize,
    () => layout.value.avatarGap,
    () => layout.value.headerPlacement,
    () => layout.value.headerGap,
    () => layout.value.borderRadius,
    () => layout.value.maxWidthPercent,
    () => layout.value.maxWidthPx,
  ],
  () => {
    scenario.value = "对话";
  }
);
const samples = [
  { name: "我", text: "明天去哪里散步？", user: true },
  {
    name: "助手",
    text: "去河边吧，沿着栈道走到旧车站。",
    user: false,
  },
  {
    name: "助手",
    text: "那里新开了一家书店。",
    user: false,
    follow: true,
  },
];
const visibleSamples = computed(() =>
  scenario.value === "对话"
    ? samples.slice(0, 2)
    : scenario.value === "连续回复"
      ? samples.slice(1)
      : []
);
</script>
<template>
  <div class="preview" aria-label="消息外观预览">
    <div class="preview-tools">
      <template v-if="!collapsed"
        ><button
          v-for="mode in scenarios"
          :key="mode"
          type="button"
          :aria-pressed="scenario === mode"
          @click="scenario = mode"
        >
          {{ mode }}
        </button></template
      >
      <button
        type="button"
        class="toggle"
        :aria-expanded="!collapsed"
        @click="collapsed = !collapsed"
      >
        {{ collapsed ? "展开预览" : "收起预览" }}
      </button>
    </div>
    <div v-if="!collapsed" :key="scenario" class="examples">
      <div
        v-for="sample in visibleSamples"
        :key="sample.text"
        class="sample-row"
        :class="{
          right:
            bubbles &&
            (sample.user ? layout.userAlign : layout.assistantAlign) ===
              'right',
          user: sample.user,
          continuation: sample.follow && layout.continuous,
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
            v-if="!sample.follow || !layout.continuous"
            class="meta"
            :class="{ outside: headerOut }"
            :style="{
              marginBottom: headerOut ? layout.headerGap + 'px' : '4px',
            }"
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
            <small
              class="process"
              v-if="
                scenario === '连续回复' && !sample.follow && layout.continuous
              "
              >{{
                prefs.autoCollapseTurnProcess
                  ? "› 已完成 2 个步骤"
                  : "查询路线 · 查看沿途地点"
              }}</small
            >
            {{ sample.text }}
          </div>
        </div>
      </div>
      <small
        v-if="scenario === '系统消息'"
        class="system-sample"
        :style="
          layout.systemAlign === 'center'
            ? {
                justifySelf: 'center',
                maxWidth: layout.systemMaxWidthPercent + '%',
              }
            : {}
        "
        >系统消息 · 已压缩上下文，较早的对话已整理为摘要。</small
      >
    </div>
  </div>
</template>
<style scoped>
.preview {
  --radius: v-bind("bubbles ? layout.borderRadius+'px' : '6px'");
  padding: 6px 10px;
  background: var(--sidebar-bg);
  border: 1px solid var(--border-color);
  border-radius: 10px;
}
.preview-tools {
  display: flex;
  gap: 4px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 3px;
}
.preview-tools button {
  font: inherit;
  border: 0;
  cursor: pointer;
  font-size: 12px;
  border-radius: 5px;
  color: var(--text-color-secondary);
  background: transparent;
  padding: 3px 6px;
}
.preview-tools button[aria-pressed="true"],
.preview-tools button:hover {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
}
.preview-tools .toggle {
  margin-left: auto;
  color: var(--el-color-primary);
}
.examples {
  display: grid;
  gap: 4px;
  max-height: clamp(96px, calc(40vh - 130px), 240px);
  overflow-y: auto;
  scrollbar-gutter: stable;
  overscroll-behavior: auto;
}
.continuation .face {
  visibility: hidden;
}
.process,
.system-sample {
  display: block;
  font-size: 12px;
  color: var(--text-color-secondary);
}
.system-sample {
  padding: 10px;
  box-sizing: border-box;
  background: var(--input-bg);
  border-radius: 6px;
}
.sample-row {
  display: flex;
  align-items: flex-start;
  --sample: color-mix(in srgb, var(--text-color) 5%, var(--card-bg));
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
  padding: 4px 10px;
}
.continuation .stack:has(.sample-text:only-child) {
  padding-block: 4px;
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
