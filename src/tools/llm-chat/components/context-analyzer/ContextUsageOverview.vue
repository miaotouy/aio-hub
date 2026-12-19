<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<template>
  <section class="usage-overview" aria-label="本轮输入用量">
    <button type="button" class="usage-summary" @click="emit('showAnalysis')">
      <span class="total"
        ><strong>{{ total.toLocaleString() }}</strong> {{ unit }}</span
      >
      <span v-if="hasTokens"
        >{{ stats.totalCharCount.toLocaleString() }} 字符</span
      >
      <span>{{ stats.messageCount.toLocaleString() }} 条消息</span>
      <span class="analysis-link">详细分析 <ChevronRight :size="14" /></span>
    </button>
    <button
      v-if="chartTotal"
      type="button"
      class="usage-bar"
      aria-label="查看来源占比详情"
      @click="emit('showAnalysis')"
    >
      <el-tooltip
        v-for="group in positiveGroups"
        :key="group.id"
        :content="group.tooltip"
        :show-after="120"
      >
        <span
          :class="`category-${group.category}`"
          :style="{ flex: group.value }"
        />
      </el-tooltip>
    </button>
    <div v-if="legend.length" class="usage-legend">
      <el-tooltip
        v-for="group in legend"
        :key="group.id"
        :content="group.tooltip"
        :show-after="120"
      >
        <button
          type="button"
          :class="`category-${group.category}`"
          @click="emit('showAnalysis')"
        >
          {{ group.name }} <b>{{ group.label }}</b>
        </button>
      </el-tooltip>
      <span v-if="hasReduction">占比按处理前用量计算</span>
      <span v-else-if="chartTotal && chartTotal !== total"
        >按已统计来源计算占比</span
      >
    </div>
    <div v-if="hasTokens" class="usage-breakdown">
      <span v-if="stats.nativeToolTokenCount != null"
        >消息合计 {{ messageTokens.toLocaleString() }} tokens<template
          v-if="messageParts"
          >（{{ messageParts }}）</template
        ></span
      >
      <span v-else-if="messageParts">{{ messageParts }}</span>
      <span v-if="stats.nativeToolTokenCount != null"
        >工具声明约
        {{ stats.nativeToolTokenCount.toLocaleString() }} tokens</span
      >
      <span class="tokenizer"
        >{{ stats.tokenizerName }}{{ stats.tokenizerName ? " · " : ""
        }}{{ stats.isEstimated ? "含估算" : "本地统计" }}</span
      >
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { ChevronRight } from "lucide-vue-next";
import type { ContextPreviewData } from "@/shared/chat/context";
import {
  buildContextChartGroups,
  contextChartTotal,
} from "../../composables/visualization/contextChartData";

const props = defineProps<{ contextData: ContextPreviewData }>();
const emit = defineEmits<{ showAnalysis: [] }>();
const stats = computed(() => props.contextData.statistics);
const hasTokens = computed(() => stats.value.totalTokenCount != null);
const unit = computed(() => (hasTokens.value ? "tokens" : "字符"));
const total = computed(
  () => stats.value.totalTokenCount ?? stats.value.totalCharCount
);
const messageTokens = computed(
  () => total.value - (stats.value.nativeToolTokenCount ?? 0)
);
const messageParts = computed(() =>
  [
    stats.value.textTokenCount != null &&
      `文本 ${stats.value.textTokenCount.toLocaleString()}`,
    stats.value.attachmentTokenCount != null &&
      `附件估算 ${stats.value.attachmentTokenCount.toLocaleString()}`,
  ]
    .filter(Boolean)
    .join("，")
);
const groups = computed(() =>
  buildContextChartGroups(
    props.contextData,
    hasTokens.value ? "token" : "char",
    { includeDetails: false }
  )
);
const chartTotal = computed(() => contextChartTotal(groups.value));
const hasReduction = computed(() =>
  groups.value.some(
    (group) => group.category === "processing" && group.value < 0
  )
);
const legend = computed(() =>
  groups.value.map((group) => {
    const tokens =
      group.tokens != null
        ? `${group.estimated ? "约 " : ""}${group.tokens.toLocaleString()} tokens`
        : "";
    const chars =
      group.chars != null ? `${group.chars.toLocaleString()} 字符` : "";
    const share =
      group.value > 0
        ? `${((group.value / chartTotal.value) * 100).toFixed(1)}%`
        : "";
    const label =
      share || (hasTokens.value ? tokens || chars : chars || tokens);
    const tooltip = [group.name, tokens, chars, share]
      .filter(Boolean)
      .join(" · ");
    return { ...group, label, tooltip };
  })
);
const positiveGroups = computed(() =>
  legend.value.filter((group) => group.value > 0)
);
</script>

<style scoped src="./context-chart-colors.css"></style>
<style scoped>
.usage-overview {
  display: grid;
  gap: 5px;
  padding: 7px 14px 3px;
  border-top: 1px solid var(--border-color);
  color: var(--el-text-color-regular);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
button {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.usage-summary,
.usage-legend,
.usage-breakdown {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 16px;
}
.usage-summary {
  align-items: baseline;
}
.total strong {
  font-size: 21px;
  line-height: 1.2;
  color: var(--el-text-color-primary);
}
.analysis-link {
  display: inline-flex;
  align-items: center;
  margin-left: auto;
  color: var(--el-color-primary);
}
.usage-bar {
  gap: 0;
  height: 9px;
  overflow: hidden;
  border-radius: 3px;
}
.usage-bar span {
  height: 100%;
  background: var(--category-color);
}
.usage-legend button::before {
  content: "";
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--category-color);
}
.usage-legend b {
  color: var(--el-text-color-primary);
}
.usage-legend button:hover,
.usage-summary:hover strong {
  color: var(--el-color-primary);
}
.usage-breakdown {
  column-gap: 12px;
  color: var(--el-text-color-secondary);
}
.tokenizer {
  margin-left: auto;
  overflow-wrap: anywhere;
}
</style>
