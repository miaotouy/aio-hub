<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import Avatar from "@/components/common/Avatar.vue";
import {
  AgentCategoryLabels,
  type AgentBaseConfig,
} from "@/shared/agents/types";
import AgentPresetPreview from "./AgentPresetPreview.vue";

const props = defineProps<{
  config: AgentBaseConfig;
  avatar: string;
  resourceCount?: number;
  failed?: boolean;
}>();
const section = ref("概览");
const sections = computed(() => [
  "概览",
  ...(props.config.greetings?.length ? ["开局"] : []),
  "角色指令",
  ...(props.resourceCount !== undefined
    ? [{ label: `资源 ${props.resourceCount}`, value: "资源" }]
    : []),
]);
</script>

<template>
  <section class="detail" :aria-label="config.displayName || config.name">
    <header class="identity">
      <Avatar
        :src="avatar"
        :alt="config.name"
        :size="64"
        shape="square"
        :radius="12"
      />
      <div class="title">
        <h3>{{ config.displayName || config.name }}</h3>
        <div class="meta">
          <span v-if="config.category">{{
            AgentCategoryLabels[config.category] || config.category
          }}</span>
          <span v-if="config.agentVersion">版本 {{ config.agentVersion }}</span>
          <slot name="meta" />
        </div>
      </div>
      <slot name="action" />
    </header>
    <slot v-if="failed" name="error" />
    <template v-else>
      <el-segmented
        v-model="section"
        :options="sections"
        aria-label="预览内容"
      />
      <div
        :key="section"
        class="preview-scroll"
        :class="{ 'resource-tab': section === '资源' }"
      >
        <template v-if="section === '概览'">
          <div v-if="config.tags?.length" class="tags">
            <span v-for="tag in config.tags" :key="tag">{{ tag }}</span>
          </div>
          <slot name="gallery" />
          <slot name="overview">
            <AgentPresetPreview :config="config" section="概览" />
          </slot>
        </template>
        <slot v-else-if="section === '资源'" name="resources" />
        <slot
          v-else-if="section === '开局' && $slots.greetings"
          name="greetings"
        />
        <AgentPresetPreview v-else :config="config" :section="section" />
      </div>
    </template>
  </section>
</template>

<style scoped>
.detail {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overflow-wrap: anywhere;
}
.identity,
.meta,
.tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
}
.title {
  flex: 1;
  min-width: 110px;
}
h3 {
  margin: 0;
  font-size: 20px;
  line-height: 1.4;
}
.meta {
  color: var(--text-color-secondary);
  font-size: 13px;
}
.meta:not(:empty) {
  margin-top: 5px;
}
.el-segmented {
  align-self: flex-start;
  flex-shrink: 0;
  max-width: 100%;
  overflow-x: auto;
}
.preview-scroll {
  min-height: 90px;
  overflow: auto;
  scrollbar-color: var(--scrollbar-thumb-color) transparent;
}
.resource-tab {
  container-type: inline-size;
}
.tags {
  gap: 6px;
  margin-bottom: 10px;
}
.tags span {
  font-size: 12px;
  color: var(--primary-color);
  padding: 3px 7px;
  background: color-mix(in srgb, var(--primary-color) 10%, transparent);
  border-radius: 5px;
}
</style>
