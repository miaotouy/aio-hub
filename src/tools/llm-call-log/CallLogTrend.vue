<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { init, use, type ECharts, type ComposeOption } from "echarts/core";
import {
  BarChart,
  LineChart,
  type BarSeriesOption,
  type LineSeriesOption,
} from "echarts/charts";
import {
  GridComponent,
  TooltipComponent,
  type GridComponentOption,
  type TooltipComponentOption,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { CallLogStats } from "@/shared/runtime/call-logs";
import { stamp } from "./labels";

use([BarChart, LineChart, GridComponent, TooltipComponent, CanvasRenderer]);
const props = defineProps<{
  trend: CallLogStats["trend"];
  kind: "calls" | "tokens";
}>();
const emit = defineEmits<{ select: [from: number, to: number] }>();
const surface = ref<HTMLElement>();
let chart: ECharts | undefined;
let resize: ResizeObserver | undefined;
let theme: MutationObserver | undefined;
const axisTime = (value: number) =>
  new Intl.DateTimeFormat(
    "zh-CN",
    props.trend[0] &&
      props.trend[props.trend.length - 1].to - props.trend[0].from <=
        2 * 86_400_000
      ? { hour: "2-digit", minute: "2-digit", hour12: false }
      : { month: "numeric", day: "numeric" }
  ).format(value);
function draw() {
  if (!surface.value || !chart) return;
  const css = getComputedStyle(surface.value);
  const color = (key: string) => css.getPropertyValue(key).trim();
  const accent = color("--el-color-primary");
  const secondary = color("--el-color-success");
  const muted = color("--el-text-color-secondary");
  const line = color("--el-border-color-lighter");
  const option: ComposeOption<
    | BarSeriesOption
    | LineSeriesOption
    | GridComponentOption
    | TooltipComponentOption
  > = {
    animation: false,
    grid: { left: 6, right: 9, top: 15, bottom: 5, outerBoundsMode: "same" },
    color: [accent, secondary],
    xAxis: {
      type: "category",
      data: props.trend.map((item) => stamp(item.from)),
      axisLine: { lineStyle: { color: line } },
      axisTick: { show: false },
      axisLabel: {
        color: muted,
        hideOverlap: true,
        interval: Math.max(0, Math.ceil(props.trend.length / 7) - 1),
        formatter: (_text, index) =>
          props.trend[index] ? axisTime(props.trend[index].from) : "",
      },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      splitNumber: 3,
      axisLabel: {
        color: muted,
        formatter: (n: number) =>
          n >= 1_000_000
            ? `${n / 1_000_000}m`
            : n >= 1000
              ? `${n / 1000}k`
              : `${n}`,
      },
      splitLine: { lineStyle: { color: line } },
    },
    tooltip: {
      trigger: "axis",
      renderMode: "richText",
      backgroundColor: color("--el-bg-color-overlay"),
      borderColor: line,
      textStyle: { color: color("--el-text-color-primary") },
    },
    series:
      props.kind === "calls"
        ? [
            {
              type: "bar",
              name: "调用",
              data: props.trend.map((item) => item.calls),
              barMaxWidth: 20,
              itemStyle: { borderRadius: [3, 3, 0, 0] },
            },
          ]
        : [
            {
              type: "line",
              name: "输入",
              data: props.trend.map((item) => item.input),
              symbolSize: 5,
              showSymbol: true,
              connectNulls: false,
            },
            {
              type: "line",
              name: "输出",
              data: props.trend.map((item) => item.output),
              symbolSize: 5,
              showSymbol: true,
              connectNulls: false,
            },
          ],
  };
  chart.setOption(option, { notMerge: true });
}
onMounted(() => {
  if (!surface.value) return;
  chart = init(surface.value);
  chart.getZr().on("click", ({ offsetX, offsetY }) => {
    if (!chart?.containPixel({ gridIndex: 0 }, [offsetX, offsetY])) return;
    const result = chart.convertFromPixel({ xAxisIndex: 0 }, [
      offsetX,
      offsetY,
    ]);
    const index = Array.isArray(result) ? result[0] : result;
    const item = props.trend[Math.round(Number(index))];
    if (item) emit("select", item.from, item.to);
  });
  resize = new ResizeObserver(() => chart?.resize());
  resize.observe(surface.value);
  theme = new MutationObserver(draw);
  for (const el of [document.documentElement, document.body])
    theme.observe(el, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
  draw();
});
watch(() => props.trend, draw);
onBeforeUnmount(() => {
  resize?.disconnect();
  theme?.disconnect();
  chart?.dispose();
});
</script>
<template>
  <div
    class="chart"
    ref="surface"
    role="img"
    :aria-label="
      kind === 'calls' ? '调用次数趋势' : '已报告 Token 输入和输出趋势'
    "
  />
</template>
<style scoped>
.chart {
  width: 100%;
  height: 164px;
}
</style>
