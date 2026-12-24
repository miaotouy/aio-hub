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
import { ArrowUpRight } from "lucide-vue-next";
import type { Component } from "vue";

/**
 * 可复用的配置分组组件，提供统一的折叠/展开样式和交互
 */

withDefaults(
  defineProps<{
    title: string;
    icon?: Component | string;
    expanded?: boolean;
    actionLabel?: string;
  }>(),
  { expanded: true }
);

const emit = defineEmits<{
  (e: "update:expanded", value: boolean): void;
  (e: "action"): void;
}>();
</script>

<template>
  <div class="config-section">
    <div class="section-heading">
      <button
        type="button"
        class="config-section-header"
        :aria-expanded="expanded"
        @click="emit('update:expanded', !expanded)"
      >
        <component v-if="icon" :is="icon" class="section-icon" />
        <span class="config-section-title">{{ title }}</span>
        <i-ep-arrow-down class="collapse-icon" />
      </button>
      <button
        v-if="actionLabel"
        type="button"
        class="section-action"
        @click="emit('action')"
      >
        {{ actionLabel }}<ArrowUpRight :size="14" aria-hidden="true" />
      </button>
    </div>
    <div v-show="expanded" class="config-section-content">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.config-section {
  margin-bottom: 12px;
  background: var(--card-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 10px;
}

.section-heading {
  display: flex;
  align-items: center;
  border-radius: inherit;
  background: color-mix(in srgb, var(--primary-color) 5%, transparent);
}

.section-heading:has([aria-expanded="true"]) {
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
}

.config-section-header,
.section-action {
  display: flex;
  align-items: center;
  border: 0;
  background: transparent;
  color: var(--text-color);
  font: inherit;
  cursor: pointer;
  transition: background-color 0.15s;
}

.config-section-header {
  flex: 1;
  min-width: 0;
  gap: 8px;
  padding: 0 12px;
  min-height: 40px;
  border-radius: inherit;
  font-size: 13px;
  font-weight: 600;
}

.config-section-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.section-icon {
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--primary-color);
}

.collapse-icon {
  flex: none;
  color: var(--text-color-secondary);
  transition: transform 0.2s;
}

.config-section-header[aria-expanded="true"] .collapse-icon {
  transform: rotate(180deg);
}

.section-action {
  gap: 3px;
  flex: none;
  padding: 5px 6px;
  margin-right: 6px;
  border-radius: 5px;
  color: var(--text-color-secondary);
  font-size: 12px;
}

.config-section-header:hover,
.section-action:hover {
  color: var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 9%, transparent);
}

.config-section-content {
  border-top: var(--border-width) solid var(--border-color);
  padding: 12px;
}
</style>
