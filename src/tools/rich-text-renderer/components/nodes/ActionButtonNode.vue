<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts">
import { computed, inject, type Ref } from "vue";
import {
  messageActionContextKey,
  useMessageAction,
  type MessageActionContext,
} from "../../composables/useMessageAction";

const props = defineProps<{
  nodeId: string;
  label: string;
  content: string;
  action: "send" | "input" | "copy";
  style?: string;
  compact?: boolean;
  context?: MessageActionContext;
}>();

// 注入来自父组件（MessageContent）的消息 ID 和设置
const messageId = inject<string | undefined>("messageId", undefined);
const agentInteractionConfig = inject<
  Ref<{ sendButtonCreateBranch?: boolean } | undefined> | undefined
>("agentInteractionConfig", undefined);
const inheritedContext = inject(messageActionContextKey, undefined);
const {
  execute: handleClick,
  copied,
  disabled,
  busy,
  tooltip: tooltipContent,
} = useMessageAction(
  () => props,
  () =>
    props.context ??
    inheritedContext?.value ?? {
      messageId,
      createBranch: agentInteractionConfig?.value?.sendButtonCreateBranch,
    }
);

// 安全过滤样式：防止 position: fixed 等覆盖主应用
const safeStyle = computed(() => {
  if (!props.style || props.compact) return undefined;

  // 简单的分号分割解析（不使用复杂的 CSS Parser 以保持轻量）
  // 移除 position, z-index, top, left, right, bottom 等可能导致脱离文档流的属性
  return (
    props.style
      .split(";")
      .filter((rule) => {
        const [key] = rule.split(":");
        if (!key) return false;
        const trimmedKey = key.trim().toLowerCase();
        // 禁止定位属性和过大的层级
        return ![
          "position",
          "z-index",
          "top",
          "left",
          "right",
          "bottom",
        ].includes(trimmedKey);
      })
      .join(";") + "; position: relative; z-index: 1;"
  ); // 强制重置为安全值
});
</script>

<template>
  <el-tooltip
    :content="tooltipContent"
    placement="top"
    :show-after="300"
    :hide-after="100"
  >
    <template #content
      ><div class="action-tooltip">{{ tooltipContent }}</div></template
    >
    <button
      type="button"
      :class="[
        'nodrag nopan',
        {
          'action-button': !props.style || compact,
          'is-compact': compact,
          [`action-${props.action}`]: !props.style,
        },
      ]"
      :style="safeStyle"
      :disabled="!!disabled"
      :aria-busy="action === 'send' && busy"
      @click.stop="handleClick"
      @dblclick.stop
      @keydown.enter.stop
      @keydown.space.stop
    >
      <!-- 如果没有内联样式，使用带图标的默认布局 -->
      <template v-if="!props.style || compact">
        <span class="action-icon" v-if="props.action === 'copy' && copied"
          >✅</span
        >
        <span class="action-label">{{ props.label }}</span>
      </template>
      <!-- 如果有内联样式，只显示文本内容，完全由 style 控制外观 -->
      <template v-else>
        {{ props.label }}
      </template>
    </button>
  </el-tooltip>
</template>

<style scoped>
.action-tooltip {
  white-space: pre-line;
  max-width: 300px;
  overflow-wrap: anywhere;
}
.action-button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 12px;
  margin: 2px 4px;
  font-size: 13px;
  line-height: 1.4;
  color: var(--primary-color);
  background: var(--card-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 16px;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
  vertical-align: middle;
}
.action-button:hover {
  border-color: var(--primary-color);
  background: var(--container-bg);
}
.action-button:disabled {
  opacity: 0.55;
  cursor: default;
}
.action-button.is-compact {
  margin: 0;
  padding: 5px 10px;
  min-height: 30px;
  max-width: 100%;
  min-width: 0;
  border-radius: 6px;
  color: var(--text-color);
  font-size: 12px;
  box-sizing: border-box;
}
.is-compact .action-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.action-button:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}
</style>
