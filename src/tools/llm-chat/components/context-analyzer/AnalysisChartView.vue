<!-- Copyright 2025-2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

<template>
  <div class="analysis-chart-view">
    <section class="distribution-panel" aria-label="上下文内容分布">
      <header class="panel-header">
        <h3>上下文构成</h3>
        <el-radio-group v-model="chartMode" size="small" aria-label="统计单位">
          <el-radio-button value="token" :disabled="!hasTokens"
            >Token</el-radio-button
          >
          <el-radio-button value="char">字符</el-radio-button>
        </el-radio-group>
      </header>
      <div class="context-summary">
        <div class="total-usage">
          <span class="summary-label">上下文总量</span>
          <div class="total-value">
            {{ compactNumber(total) }}<span class="total-unit">{{ unit }}</span>
          </div>
          <span class="summary-caption">
            {{ contextData.statistics.messageCount.toLocaleString() }} 条消息
            <template v-if="effectiveMode === 'token'"
              >·
              {{ contextData.statistics.totalCharCount.toLocaleString() }}
              字符</template
            >
          </span>
        </div>
        <div class="model-summary">
          <span class="model-name">{{
            contextData.agentInfo.modelName || contextData.agentInfo.modelId
          }}</span>
          <span class="summary-caption">
            {{ contextData.statistics.isEstimated ? "含估算" : "本地统计" }}
            <template v-if="contextData.statistics.tokenizerName"
              >· {{ contextData.statistics.tokenizerName }}</template
            >
          </span>
        </div>
      </div>
      <div
        ref="chartRef"
        class="context-treemap"
        role="group"
        :aria-label="`上下文${unit}占比`"
      >
        <template v-if="chartTotal > 0">
          <el-tooltip
            v-for="tile in tiles"
            :key="tile.id"
            :show-after="150"
            :trigger="['hover', 'focus']"
            placement="top"
          >
            <template #content>
              <div class="tile-tooltip">
                <strong>{{ tile.name }}</strong>
                <span v-if="tile.name !== tile.groupName">{{
                  tile.groupName
                }}</span>
                <span
                  >{{ tile.value.toLocaleString() }} {{ unit }} ·
                  {{ tile.percent.toFixed(1) }}%</span
                >
                <div v-if="tile.members" class="tile-members">
                  <div
                    v-for="member in tile.members"
                    :key="member.id"
                    class="tile-member"
                  >
                    <span>{{ member.name }}</span
                    ><span>{{ member.value.toLocaleString() }} {{ unit }}</span>
                  </div>
                </div>
              </div>
            </template>
            <div
              class="context-tile"
              :class="[
                `category-${tile.category}`,
                { 'tile-compact': tile.width < 130 || tile.height < 85 },
                { 'tile-micro': tile.width < 48 || tile.height < 34 },
              ]"
              :style="{
                left: `${tile.x}px`,
                top: `${tile.y}px`,
                width: `${tile.width}px`,
                height: `${tile.height}px`,
              }"
              tabindex="0"
              :aria-label="`${tile.name}，${tile.value.toLocaleString()} ${unit}，占 ${tile.percent.toFixed(1)}%`"
            >
              <template v-if="tile.width >= 48 && tile.height >= 34">
                <span class="tile-name">{{ tile.name }}</span>
                <span v-if="tile.height >= 55" class="tile-value"
                  >{{ compactNumber(tile.value)
                  }}<span v-if="tile.width >= 145">
                    · {{ tile.percent.toFixed(1) }}%</span
                  ></span
                >
                <span
                  v-if="
                    tile.width >= 150 &&
                    tile.height >= 110 &&
                    tile.name !== tile.groupName
                  "
                  class="tile-group"
                  >{{ tile.groupName }}</span
                >
              </template>
            </div>
          </el-tooltip>
        </template>
        <div v-else class="chart-empty">暂无可分析的上下文内容</div>
      </div>
      <div class="chart-legend" aria-label="来源统计">
        <div
          v-for="group in positiveGroups"
          :key="group.id"
          class="legend-item"
          :class="`category-${group.category}`"
        >
          <span class="color-indicator" aria-hidden="true"></span
          ><span>{{ group.name }}</span>
          <span class="legend-value">{{ compactNumber(group.value) }}</span
          ><span class="legend-percent">{{ percentage(group.value) }}%</span>
        </div>
      </div>
      <p v-if="hasEnlargedTiles" class="adjustment-note">
        小项按最小尺寸显示，精确占比见数值。
      </p>
      <p v-if="reduction < 0" class="adjustment-note">
        后处理减少 {{ Math.abs(reduction).toLocaleString() }}
        {{ unit }}，面积按处理前构成展示。
      </p>
    </section>
    <details class="stats-detail">
      <summary>
        <span>详细统计</span><span class="detail-hint">精确数值</span
        ><ChevronDown :size="14" />
      </summary>
      <div class="stats-table-wrap">
        <table class="stats-table">
          <thead>
            <tr>
              <th scope="col">来源</th>
              <th scope="col">Token</th>
              <th scope="col">字符</th>
              <th scope="col">
                {{ effectiveMode === "token" ? "Token" : "字符" }}占比
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="group in groups"
              :key="group.id"
              :class="`category-${group.category}`"
            >
              <th scope="row">
                <span class="stats-label"
                  ><span class="color-indicator" aria-hidden="true"></span
                  >{{ group.name
                  }}<span
                    v-if="group.estimated && group.tokens !== undefined"
                    class="estimate-label"
                    >估算</span
                  ></span
                >
              </th>
              <td>{{ group.tokens?.toLocaleString() ?? "未统计" }}</td>
              <td>{{ group.chars?.toLocaleString() ?? "未统计" }}</td>
              <td>
                {{ group.value >= 0 ? `${percentage(group.value)}%` : "减少" }}
              </td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">总计</th>
              <td>
                {{
                  contextData.statistics.totalTokenCount?.toLocaleString() ??
                  "未统计"
                }}
              </td>
              <td>
                {{ contextData.statistics.totalCharCount.toLocaleString() }}
              </td>
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </details>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, toRef } from "vue";
import { ChevronDown } from "lucide-vue-next";
import {
  useContextChart,
  type ChartMode,
} from "../../composables/visualization/useContextChart";
import type { ContextPreviewData } from "@/shared/chat/context";

const props = defineProps<{
  contextData: ContextPreviewData;
  isActive: boolean;
}>();
const chartMode = ref<ChartMode>("token");
const hasTokens = computed(
  () => props.contextData.statistics.totalTokenCount !== undefined
);
const effectiveMode = computed(() =>
  hasTokens.value ? chartMode.value : "char"
);
const unit = computed(() =>
  effectiveMode.value === "token" ? "tokens" : "字符"
);
const total = computed(() =>
  effectiveMode.value === "token"
    ? (props.contextData.statistics.totalTokenCount ?? 0)
    : props.contextData.statistics.totalCharCount
);
const { chartRef, groups, tiles, chartTotal, hasEnlargedTiles } =
  useContextChart(
    toRef(props, "contextData"),
    effectiveMode,
    toRef(props, "isActive")
  );
const positiveGroups = computed(() =>
  groups.value.filter((group) => group.value > 0)
);
const reduction = computed(
  () =>
    groups.value.find((group) => group.category === "processing")?.value ?? 0
);
const percentage = (value: number) =>
  chartTotal.value > 0 ? ((value / chartTotal.value) * 100).toFixed(1) : "0.0";
const numberFormatter = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const compactNumber = (value: number) => numberFormatter.format(value);
</script>

<style scoped>
.analysis-chart-view {
  min-height: 100%;
  display: flex;
  flex-direction: column;
  padding: 20px;
  gap: 12px;
  box-sizing: border-box;
  color: var(--el-text-color-primary);
}
.distribution-panel {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  padding: 18px;
  border: 1px solid var(--el-border-color);
  border-radius: 12px;
  background: var(--el-bg-color-overlay);
}
.panel-header,
.context-summary {
  display: flex;
  justify-content: space-between;
  gap: 20px;
}
.panel-header {
  align-items: center;
}
.panel-header h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.context-summary {
  align-items: flex-end;
  padding: 16px 0;
}
.total-usage,
.model-summary {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}
.summary-label,
.summary-caption {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}
.total-value {
  font-size: 36px;
  line-height: 1.2;
  font-weight: 600;
  letter-spacing: -1px;
  font-variant-numeric: tabular-nums;
}
.total-unit {
  margin-left: 8px;
  font-size: 14px;
  color: var(--el-text-color-secondary);
  font-weight: 400;
  letter-spacing: normal;
}
.model-summary {
  max-width: 50%;
  text-align: right;
}
.model-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 500;
}
.context-treemap {
  position: relative;
  flex: 1;
  min-height: 220px;
  overflow: hidden;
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
.context-tile {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-sizing: border-box;
  overflow: hidden;
  padding: 14px;
  border: 1px solid color-mix(in srgb, var(--category-color) 48%, transparent);
  border-radius: 8px;
  background: color-mix(
    in srgb,
    var(--category-color) 10%,
    var(--el-bg-color-overlay)
  );
  transition:
    background-color 120ms,
    border-color 120ms;
}
.context-tile:hover,
.context-tile:focus-visible {
  background: color-mix(
    in srgb,
    var(--category-color) 18%,
    var(--el-bg-color-overlay)
  );
  border-color: var(--category-color);
}
.context-tile:focus-visible {
  outline: 2px solid var(--el-text-color-primary);
  outline-offset: -3px;
}
.tile-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}
.tile-value {
  font-size: 13px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}
.tile-group {
  margin-top: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tile-compact {
  padding: 6px 8px;
  gap: 2px;
}
.tile-compact .tile-name {
  font-size: 12px;
  line-height: 18px;
}
.tile-compact .tile-value {
  font-size: 12px;
}
.tile-micro {
  padding: 0;
  border-radius: 3px;
}
.tile-tooltip {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 300px;
  overflow-wrap: anywhere;
}
.tile-members {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 240px;
  overflow-y: auto;
  padding-top: 8px;
  border-top: 1px solid currentColor;
  margin-top: 4px;
}
.tile-member {
  display: flex;
  justify-content: space-between;
  gap: 16px;
}
.tile-member > :last-child {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.chart-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px dashed var(--el-border-color);
  border-radius: 8px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.chart-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 22px;
  padding-top: 18px;
}
.legend-item,
.stats-label {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
}
.color-indicator {
  display: inline-block;
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: var(--category-color);
}
.legend-value,
.legend-percent {
  color: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
}
.legend-percent {
  font-size: 11px;
}
.adjustment-note {
  margin: 14px 0 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.stats-detail {
  flex-shrink: 0;
  border: 1px solid var(--el-border-color);
  border-radius: 10px;
  background: var(--el-bg-color-overlay);
}
.stats-detail summary {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 18px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  list-style: none;
}
.stats-detail summary::-webkit-details-marker {
  display: none;
}
.detail-hint {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  font-weight: 400;
}
.stats-detail[open] summary svg {
  transform: rotate(180deg);
}
.stats-table-wrap {
  padding: 0 18px 12px;
  overflow-x: auto;
}
.stats-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.stats-table th,
.stats-table td {
  padding: 11px 10px;
  text-align: right;
  font-weight: 400;
}
.stats-table th:first-child {
  text-align: left;
  padding-left: 0;
}
.stats-table th:last-child,
.stats-table td:last-child {
  padding-right: 0;
}
.stats-table thead {
  color: var(--el-text-color-secondary);
}
.stats-table tbody,
.stats-table tfoot {
  border-top: 1px solid var(--el-border-color-light);
}
.stats-table tfoot th,
.stats-table tfoot td {
  font-weight: 600;
}
.estimate-label {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}
@media (max-width: 700px) {
  .analysis-chart-view {
    padding: 12px;
    gap: 12px;
  }
  .distribution-panel {
    padding: 14px;
  }
  .context-summary {
    align-items: flex-start;
    flex-direction: column;
    gap: 14px;
    padding: 20px 0;
  }
  .model-summary {
    text-align: left;
    max-width: 100%;
  }
  .total-value {
    font-size: 30px;
  }
  .context-treemap {
    min-height: 280px;
  }
  .chart-legend {
    gap: 10px 16px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .context-tile {
    transition: none;
  }
}
</style>
