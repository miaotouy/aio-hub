<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import { ArrowUpRight, Cpu, Network, Wrench } from "lucide-vue-next";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import { useCallLogIcons } from "./useCallLogIcons";
import type {
  CallLogRanking,
  CallLogRankingDimension,
  CallLogRankingMetric,
} from "@/shared/runtime/call-logs";
import { number, ratio, toolLabel } from "./labels";

export interface DisplayedRanking extends CallLogRanking {
  dimension: CallLogRankingDimension;
  metric: CallLogRankingMetric;
}
const props = defineProps<{ ranking?: DisplayedRanking; loading: boolean }>();
const { modelIcon, profileIcon } = useCallLogIcons();
const icon = (id: string) =>
  dimension.value === "modelId"
    ? modelIcon({ modelId: id, profileId: "" })
    : dimension.value === "profileId"
      ? profileIcon(id)
      : "";
const selectedDimension = defineModel<CallLogRankingDimension>("dimension", {
  required: true,
});
const selectedMetric = defineModel<CallLogRankingMetric>("metric", {
  required: true,
});
// 切换时保留上一张表，列名、图标和数值随同一次查询结果更新。
const dimension = computed(
  () => props.ranking?.dimension ?? selectedDimension.value
);
const metric = computed(() => props.ranking?.metric ?? selectedMetric.value);
const emit = defineEmits<{
  group: [key: CallLogRankingDimension, id: string];
}>();
const dimensionLabels = {
  modelId: "请求模型",
  toolId: "来源工具",
  profileId: "实际渠道",
};
const metricLabel = computed(() =>
  metric.value === "tokens"
    ? "已知 Token"
    : dimension.value === "profileId"
      ? "尝试次数"
      : "调用次数"
);
const total = computed(() => props.ranking?.total ?? 0);
function label(row: CallLogRanking["rows"][number]) {
  if (dimension.value === "toolId") return toolLabel(row.id ?? undefined);
  return row.label || row.id || "模型未标记";
}
</script>

<template>
  <section class="ranking-panel" aria-label="用量排行榜" :aria-busy="loading">
    <header class="ranking-head">
      <div>
        <h2>
          用量排行
          <span v-if="loading" class="loading-status" role="status"
            >正在读取排行…</span
          >
        </h2>
        <p>点击名称查看对应日志</p>
      </div>
      <div class="ranking-controls">
        <el-radio-group
          v-model="selectedDimension"
          size="small"
          aria-label="排行维度"
        >
          <el-radio-button
            v-for="(name, key) in dimensionLabels"
            :key="key"
            :value="key"
          >
            {{ name }}
          </el-radio-button>
        </el-radio-group>
        <el-radio-group
          v-model="selectedMetric"
          size="small"
          aria-label="排行指标"
        >
          <el-radio-button value="tokens">已知 Token</el-radio-button>
          <el-radio-button value="count">{{
            selectedDimension === "profileId" ? "尝试次数" : "调用次数"
          }}</el-radio-button>
        </el-radio-group>
      </div>
    </header>
    <table v-if="ranking?.rows.length">
      <thead>
        <tr>
          <th scope="col" class="position">排名</th>
          <th scope="col">{{ dimensionLabels[dimension] }}</th>
          <th scope="col" class="numeric">{{ metricLabel }}</th>
          <th scope="col" class="share">占比</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(row, index) in ranking.rows" :key="row.id ?? ''">
          <td class="position">
            <span :class="{ leading: index < 3 }">{{ index + 1 }}</span>
          </td>
          <th scope="row">
            <button
              v-if="row.id"
              type="button"
              class="ranking-link"
              :disabled="loading"
              :title="label(row)"
              @click="emit('group', dimension, row.id)"
            >
              <span class="entry-icon"
                ><DynamicIcon
                  v-if="icon(row.id)"
                  :src="icon(row.id)" /><component
                  v-else
                  :is="
                    dimension === 'modelId'
                      ? Cpu
                      : dimension === 'profileId'
                        ? Network
                        : Wrench
                  "
                  :size="20"
              /></span>
              <span>{{ label(row) }}</span
              ><ArrowUpRight :size="13" aria-hidden="true" />
            </button>
            <span v-else class="untagged">{{ label(row) }}</span>
          </th>
          <td class="numeric">{{ number(row.value) }}</td>
          <td class="share">
            <div class="share-value">
              <span class="share-track" aria-hidden="true"
                ><span
                  :style="{
                    width: total ? `${(row.value / total) * 100}%` : '0%',
                  }"
              /></span>
              <span>{{ ratio(row.value, total) }}</span>
            </div>
          </td>
        </tr>
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" colspan="2">筛选范围合计</th>
          <td class="numeric">{{ number(ranking.total) }}</td>
          <td class="share" />
        </tr>
      </tfoot>
    </table>
    <p v-else-if="ranking" class="empty" role="status">
      {{
        metric === "tokens" ? "此范围暂无已知 Token 用量" : "此范围暂无排行记录"
      }}
    </p>
  </section>
</template>

<style scoped>
.ranking-panel {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: rgba(var(--card-bg-rgb), var(--card-opacity));
  backdrop-filter: blur(var(--ui-blur));
  color: var(--el-text-color-primary);
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
}
.ranking-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 16px;
}
.ranking-head h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}
.loading-status {
  position: absolute;
  margin-left: 6px;
  font-size: 12px;
  font-weight: 400;
  color: var(--el-text-color-secondary);
  animation: show-loading 0s 200ms backwards;
}
@keyframes show-loading {
  from {
    visibility: hidden;
  }
}
.ranking-head p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.ranking-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
table {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
}
th,
td {
  padding: 12px 14px;
  text-align: left;
  border-top: 1px solid var(--el-border-color-lighter);
}
thead,
tfoot {
  background: color-mix(in srgb, var(--el-fill-color) 65%, transparent);
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.position {
  width: 54px;
  text-align: center;
  color: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
}
.position span {
  display: inline-grid;
  place-items: center;
  min-width: 24px;
  height: 24px;
  border-radius: 4px;
}
.position .leading {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
  font-weight: 650;
}
.numeric {
  width: clamp(80px, 17%, 160px);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
tbody .numeric {
  font-weight: 650;
}
tbody tr:hover {
  background: rgba(var(--el-color-primary-rgb), 0.05);
}
tbody th {
  font-weight: 600;
}
.share {
  width: clamp(60px, 26%, 250px);
  text-align: right;
  padding-right: 14px;
}
.share-value {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  font-variant-numeric: tabular-nums;
  color: var(--el-text-color-secondary);
}
.share-value > span:last-child {
  min-width: 6ch;
}
.share-track {
  flex: 1;
  height: 4px;
  border-radius: 3px;
  background: var(--el-fill-color);
  overflow: hidden;
}
.share-track > span {
  display: block;
  height: 100%;
  background: var(--el-color-primary);
}
.ranking-link {
  display: inline-flex;
  align-items: center;
  text-align: left;
  max-width: 100%;
  gap: 10px;
  padding: 3px 0;
  border: 0;
  background: transparent;
  color: var(--el-text-color-primary);
  font: inherit;
  cursor: pointer;
}
.ranking-link > span:not(.entry-icon) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.entry-icon {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border-radius: 6px;
  background: rgba(var(--text-color-rgb), 0.05);
}
.entry-icon :deep(.dynamic-icon) {
  width: 22px;
  height: 22px;
}
.ranking-link svg {
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
}
.ranking-link:disabled {
  cursor: progress;
}
.ranking-link:enabled:hover,
.ranking-link:focus-visible,
.ranking-link:enabled:hover svg {
  color: var(--el-color-primary);
}
.untagged {
  color: var(--el-text-color-secondary);
  font-weight: 400;
}
.empty {
  display: grid;
  place-items: center;
  margin: 0;
  padding: 12px;
  min-height: 100px;
  color: var(--el-text-color-secondary);
}
@container (max-width: 500px) {
  .share-track {
    display: none;
  }
  .share {
    width: 70px;
  }
  .position {
    width: 44px;
  }
}
</style>
