<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<template>
  <details class="native-tool-declarations" :open="defaultExpanded">
    <summary class="declarations-header">
      <ChevronRight class="section-chevron" :size="16" />
      <span class="section-symbol"><Wrench :size="17" /></span>
      <strong>{{ title }}</strong>
      <span class="method-count"
        >{{ toolGroups.length }} 个工具 · {{ declarations.length }} 个方法</span
      >
      <span v-if="tokenCount !== undefined" class="total-count"
        >约 {{ tokenCount.toLocaleString() }} tokens</span
      >
    </summary>
    <div class="declarations-content">
      <slot name="intro" />
      <div v-if="declarations.length" class="declarations-toolbar">
        <el-input
          v-if="declarations.length > 4"
          v-model="search"
          placeholder="搜索工具名称、说明或参数"
          clearable
          ><template #prefix><Search :size="14" /></template
        ></el-input>
        <div class="expand-actions">
          <el-button link size="small" @click="setAll(true)">全部展开</el-button
          ><el-button link size="small" @click="setAll(false)"
            >全部收起</el-button
          >
        </div>
      </div>
      <p v-if="!declarations.length" class="empty-state">{{ emptyText }}</p>
      <p v-else-if="!filtered.length" class="empty-state">没有匹配的工具方法</p>
      <details
        v-for="group in filteredGroups"
        :key="group.id"
        class="tool-group"
        :open="expandedGroups.has(group.id)"
        @toggle="onGroupToggle(group.id, $event)"
      >
        <summary class="tool-group-header">
          <ChevronRight class="group-chevron" :size="15" />
          <strong>{{ group.name }}</strong>
          <span class="group-method-count"
            >{{
              group.methods.length === group.totalMethods
                ? group.methods.length
                : `${group.methods.length}/${group.totalMethods}`
            }}
            个方法</span
          >
          <span v-if="group.tokenCount !== undefined" class="method-usage"
            >约 {{ group.tokenCount.toLocaleString() }} tokens<span>
              · {{ group.charCount?.toLocaleString() }} 字符</span
            ></span
          >
        </summary>
        <div class="tool-methods">
          <details
            v-for="{ declaration, name } in group.methods"
            :key="declaration.function.name"
            :open="expanded.has(declaration.function.name)"
            @toggle="onToggle(declaration.function.name, $event)"
            class="declaration"
          >
            <summary>
              <ChevronRight class="method-chevron" :size="14" />
              <span class="method-name">{{ name }}</span>
              <span
                v-if="counts.get(declaration.function.name)"
                class="method-usage"
                >约
                {{
                  counts
                    .get(declaration.function.name)!
                    .tokenCount.toLocaleString()
                }}
                tokens
                <span
                  >·
                  {{
                    counts
                      .get(declaration.function.name)!
                      .charCount.toLocaleString()
                  }}
                  字符</span
                ></span
              >
            </summary>
            <div class="declaration-body">
              <div class="function-name">{{ declaration.function.name }}</div>
              <div class="description">
                {{ declaration.function.description }}
              </div>
              <div class="parameters-label">参数定义</div>
              <pre>{{
                JSON.stringify(declaration.function.parameters ?? {}, null, 2)
              }}</pre>
            </div>
          </details>
        </div>
      </details>
      <slot name="footer" />
    </div>
  </details>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { ChevronRight, Wrench, Search } from "lucide-vue-next";
import type { ContextPreviewData } from "@/shared/chat/context";
import { groupNativeToolDeclarations } from "./nativeToolGroups";
import type { NativeToolDeclaration } from "@/shared/tool-calling/native-declarations";
const props = withDefaults(
  defineProps<{
    declarations: NativeToolDeclaration[];
    title?: string;
    tokenCount?: number;
    emptyText?: string;
    defaultExpanded?: boolean;
    details?: ContextPreviewData["nativeToolDetails"];
  }>(),
  {
    title: "原生工具声明",
    emptyText: "当前配置没有启用的工具方法",
    defaultExpanded: true,
  }
);
const counts = computed(
  () => new Map(props.details?.map((item) => [item.name, item]))
);
const expanded = reactive(new Set<string>());
function onToggle(name: string, event: Event) {
  if ((event.target as HTMLDetailsElement).open) expanded.add(name);
  else expanded.delete(name);
}
const expandedGroups = reactive(new Set<string>());
function onGroupToggle(id: string, event: Event) {
  if ((event.target as HTMLDetailsElement).open) expandedGroups.add(id);
  else expandedGroups.delete(id);
}
function setAll(open: boolean) {
  for (const group of filteredGroups.value) {
    if (open) expandedGroups.add(group.id);
    else expandedGroups.delete(group.id);
    for (const { declaration } of group.methods) {
      if (open) expanded.add(declaration.function.name);
      else expanded.delete(declaration.function.name);
    }
  }
}
const search = ref("");
const query = computed(() => search.value.trim().toLocaleLowerCase());
const toolGroups = computed(() =>
  groupNativeToolDeclarations(props.declarations, props.details)
);
const filteredGroups = computed(() =>
  toolGroups.value
    .map((group) => ({
      ...group,
      totalMethods: group.methods.length,
      methods: query.value
        ? group.methods.filter(
            ({ declaration }) =>
              group.name.toLocaleLowerCase().includes(query.value) ||
              JSON.stringify(declaration)
                .toLocaleLowerCase()
                .includes(query.value)
          )
        : group.methods,
    }))
    .filter((group) => group.methods.length)
);
const filtered = computed(() =>
  filteredGroups.value.flatMap((group) => group.methods)
);
watch(query, (value) => {
  if (value)
    for (const group of filteredGroups.value) expandedGroups.add(group.id);
});
</script>

<style scoped>
.native-tool-declarations {
  min-width: 0;
}
.declarations-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 13px;
  padding: 4px 0;
}
.declarations-header strong {
  font-weight: 600;
}
.section-symbol {
  display: inline-flex;
  padding: 7px;
  border-radius: 7px;
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
.method-count {
  border: 1px solid var(--el-border-color-light);
  padding: 3px 7px;
  border-radius: 5px;
}
.total-count {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.method-count,
.total-count,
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
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  padding: 10px 12px;
  overflow-wrap: anywhere;
  font-size: 13px;
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
summary:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
  border-radius: 4px;
}
.section-chevron,
.group-chevron,
.method-chevron {
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
}
.native-tool-declarations[open] > summary .section-chevron,
.tool-group[open] > summary .group-chevron,
.declaration[open] > summary .method-chevron {
  transform: rotate(90deg);
}
.tool-group {
  border: 1px solid var(--el-border-color-light);
  border-radius: 8px;
  background: var(--el-fill-color-blank);
}
.tool-group-header {
  flex-wrap: wrap;
  padding: 12px;
  border-radius: 8px;
  background: var(--el-fill-color-light);
}
.tool-group-header strong {
  font-size: 13px;
  font-weight: 600;
}
.group-method-count {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.tool-methods {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px 10px 26px;
}
.declarations-content {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 14px;
}
.declarations-toolbar {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 4px;
}
.declarations-toolbar .el-input {
  flex: 1;
}
.expand-actions {
  display: flex;
  margin-left: auto;
  flex-shrink: 0;
}
.method-name {
  min-width: 0;
  flex: 1;
  line-height: 1.6;
}
.method-usage {
  margin-left: auto;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.declaration > summary:hover {
  background: var(--el-fill-color-light);
  border-radius: 6px;
}
.declaration[open] > summary {
  border-bottom: 1px solid var(--el-border-color-light);
}
.declaration-body {
  padding: 12px;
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
@media (max-width: 700px) {
  .declarations-toolbar {
    flex-wrap: wrap;
  }
  .method-usage > span {
    display: none;
  }
  .declarations-header {
    gap: 8px;
  }
  .declarations-header .total-count {
    width: 100%;
    margin-left: 26px;
  }
}
</style>
