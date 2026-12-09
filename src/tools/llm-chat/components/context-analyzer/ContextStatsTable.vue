<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<template>
  <div class="stats-table-wrap">
    <table class="stats-table">
      <thead>
        <tr>
          <th scope="col">来源</th>
          <th scope="col">Token</th>
          <th scope="col">字符</th>
          <th scope="col">{{ mode === "token" ? "Token" : "字符" }}占比</th>
        </tr>
      </thead>
      <tbody
        v-for="group in groups"
        :key="group.id"
        :class="`category-${group.category}`"
      >
        <tr class="group-row">
          <th scope="row">
            <button
              v-if="group.details"
              class="row-toggle"
              :aria-expanded="expandedGroups.has(group.id)"
              @click="toggle(expandedGroups, group.id)"
            >
              <ChevronRight
                :size="14"
                :class="{ expanded: expandedGroups.has(group.id) }"
              />
              <span class="color-indicator" aria-hidden="true"></span
              ><span>{{ group.name }}</span
              ><span class="row-hint">{{ group.details.length }} 项</span>
            </button>
            <span v-else class="row-label"
              ><span class="color-indicator" aria-hidden="true"></span
              >{{ group.name }}</span
            >
          </th>
          <td>
            {{ count(group.tokens)
            }}<span v-if="group.estimated" class="row-hint"> 估算</span>
          </td>
          <td>{{ count(group.chars) }}</td>
          <td>{{ share(group.value) }}</td>
        </tr>
        <tr
          v-if="expandedGroups.has(group.id) && group.category === 'tools'"
          class="count-note"
        >
          <td colspan="4">
            工具 Token 按逐项分词结果分摊整体估算；字符数包含声明封装。
          </td>
        </tr>
        <template v-if="expandedGroups.has(group.id)">
          <template v-for="item in group.details" :key="item.id">
            <tr class="item-row">
              <th scope="row">
                <button
                  class="row-toggle"
                  :aria-expanded="expandedItems.has(item.id)"
                  @click="toggle(expandedItems, item.id)"
                >
                  <ChevronRight
                    :size="13"
                    :class="{ expanded: expandedItems.has(item.id) }"
                  /><span class="item-name">{{ item.name }}</span>
                </button>
              </th>
              <td>
                {{ count(item.tokens)
                }}<span v-if="item.estimated" class="row-hint"> 估算</span>
              </td>
              <td>{{ count(item.chars) }}</td>
              <td>{{ share(item.value) }}</td>
            </tr>
            <tr v-if="expandedItems.has(item.id)" class="content-row">
              <td colspan="4">
                <div class="item-content">
                  <pre>{{ item.content || "空内容" }}</pre>
                  <div
                    v-if="item.attachments?.length"
                    class="attachment-counts"
                  >
                    <strong>附件</strong>
                    <div
                      v-for="(attachment, index) in item.attachments"
                      :key="index"
                    >
                      <span>{{ attachment.name }}</span
                      ><span
                        >{{ count(attachment.tokenCount) }} tokens{{
                          attachment.isEstimated ? " · 估算" : ""
                        }}</span
                      >
                    </div>
                  </div>
                </div>
              </td>
            </tr>
          </template>
        </template>
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">总计</th>
          <td>{{ count(statistics.totalTokenCount) }}</td>
          <td>{{ count(statistics.totalCharCount) }}</td>
          <td></td>
        </tr>
      </tfoot>
    </table>
  </div>
</template>

<script setup lang="ts">
import { reactive } from "vue";
import { ChevronRight } from "lucide-vue-next";
import type { ContextPreviewData } from "@/shared/chat/context";
import type {
  ChartMode,
  ContextChartGroup,
} from "../../composables/visualization/contextChartData";
const props = defineProps<{
  groups: ContextChartGroup[];
  mode: ChartMode;
  chartTotal: number;
  statistics: ContextPreviewData["statistics"];
}>();
const expandedGroups = reactive(new Set<string>());
const expandedItems = reactive(new Set<string>());
function toggle(set: Set<string>, id: string) {
  if (set.has(id)) set.delete(id);
  else set.add(id);
}
const count = (value?: number) => value?.toLocaleString() ?? "未统计";
const share = (value: number) =>
  value < 0
    ? "减少"
    : `${props.chartTotal > 0 ? ((value / props.chartTotal) * 100).toFixed(1) : "0.0"}%`;
</script>

<style scoped>
.stats-table-wrap {
  padding: 0 18px 12px;
  overflow-x: auto;
}
.stats-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
th,
td {
  padding: 11px 10px;
  text-align: right;
  font-weight: 400;
  white-space: nowrap;
}
th:first-child {
  text-align: left;
  padding-left: 0;
  width: 58%;
}
th:last-child,
td:last-child {
  padding-right: 0;
}
thead,
.row-hint {
  color: var(--el-text-color-secondary);
}
tbody,
tfoot {
  border-top: 1px solid var(--el-border-color-light);
}
tfoot th,
tfoot td {
  font-weight: 600;
}
.row-toggle,
.row-label {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.row-toggle {
  border: 0;
  border-radius: 4px;
  padding: 3px;
  margin: -3px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  text-align: left;
  width: 100%;
}
.row-toggle:hover {
  color: var(--el-color-primary);
  background: var(--el-fill-color-light);
}
.row-toggle:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
.row-toggle svg {
  flex-shrink: 0;
}
.expanded {
  transform: rotate(90deg);
}
.row-label {
  padding-left: 22px;
}
.color-indicator {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: var(--category-color);
}
.item-row {
  background: var(--el-fill-color-lighter);
}
.item-row th {
  padding-left: 22px;
}
.item-name {
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.row-hint {
  font-size: 11px;
  font-weight: 400;
}
.content-row td {
  padding: 0 0 12px 22px;
  white-space: normal;
  text-align: left;
}
.item-content {
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  background: var(--el-fill-color-blank);
}
pre {
  margin: 0;
  padding: 12px;
  max-height: 300px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: inherit;
  line-height: 1.7;
}
.attachment-counts {
  padding: 12px;
  border-top: 1px solid var(--el-border-color-light);
}
.attachment-counts > div {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-top: 6px;
}
.count-note td {
  white-space: normal;
  text-align: left;
  color: var(--el-text-color-secondary);
  font-size: 11px;
}
.category-preset {
  --category-color: var(--el-color-primary);
}
.category-worldbook {
  --category-color: var(--el-color-warning);
}
.category-history {
  --category-color: var(--el-color-success);
}
.category-tools {
  --category-color: var(--el-color-info);
}
.category-processing {
  --category-color: var(--el-color-danger);
}
</style>
