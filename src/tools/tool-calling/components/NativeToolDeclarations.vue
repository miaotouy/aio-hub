<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<template>
  <section class="native-tool-declarations">
    <div class="declarations-header">
      <strong>{{ title }} · {{ declarations.length }} 个方法</strong>
      <span v-if="tokenCount !== undefined"
        >约 {{ tokenCount.toLocaleString() }} tokens</span
      >
    </div>
    <el-input
      v-if="declarations.length > 4"
      v-model="search"
      placeholder="搜索工具名称、说明或参数"
      clearable
    />
    <p v-if="!declarations.length" class="empty-state">{{ emptyText }}</p>
    <p v-else-if="!filtered.length" class="empty-state">没有匹配的工具方法</p>
    <details
      v-for="(declaration, index) in filtered"
      :key="declaration.function.name"
      :open="index === 0"
      class="declaration"
    >
      <summary>
        {{
          declaration.function.description?.split("\n")[0] ||
          declaration.function.name
        }}
      </summary>
      <div class="declaration-body">
        <div class="function-name">{{ declaration.function.name }}</div>
        <div class="description">{{ declaration.function.description }}</div>
        <div class="parameters-label">参数定义</div>
        <pre>{{
          JSON.stringify(declaration.function.parameters ?? {}, null, 2)
        }}</pre>
      </div>
    </details>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import type { NativeToolDeclaration } from "@/shared/tool-calling/native-declarations";
const props = withDefaults(
  defineProps<{
    declarations: NativeToolDeclaration[];
    title?: string;
    tokenCount?: number;
    emptyText?: string;
  }>(),
  { title: "原生工具声明", emptyText: "当前配置没有启用的工具方法" }
);
const search = ref("");
const filtered = computed(() => {
  const query = search.value.trim().toLocaleLowerCase();
  return query
    ? props.declarations.filter((entry) =>
        JSON.stringify(entry).toLocaleLowerCase().includes(query)
      )
    : props.declarations;
});
</script>

<style scoped>
.native-tool-declarations {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.declarations-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}
.declarations-header span,
.empty-state,
.function-name,
.parameters-label {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.declaration {
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  background: var(--input-bg);
}
summary {
  cursor: pointer;
  padding: 10px 12px;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.declaration-body {
  padding: 0 12px 12px;
}
.function-name {
  font-family: var(--el-font-family-mono);
  overflow-wrap: anywhere;
}
.description {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 13px;
  margin: 10px 0;
}
pre {
  margin: 6px 0 0;
  padding: 10px;
  background: var(--card-bg);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
  max-height: 320px;
  overflow: auto;
}
</style>
