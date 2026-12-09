// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { computed, onScopeDispose, ref, watch, type Ref } from "vue";
import { hierarchy, treemap, treemapSquarify } from "d3-hierarchy";
import type { ContextPreviewData } from "@/shared/chat/context";
import {
  buildContextChartGroups,
  type ChartMode,
  type ContextChartItem,
} from "./contextChartData";

export type { ChartMode } from "./contextChartData";

const MIN_TILE_WIDTH = 64;
const MIN_TILE_HEIGHT = 40;

export function layoutContextChart(
  groups: ContextChartItem[],
  width: number,
  height: number
) {
  const total = groups.reduce(
    (sum, group) => sum + Math.max(0, group.value),
    0
  );
  if (width <= 0 || height <= 0 || total === 0)
    return { tiles: [], enlarged: false };
  const minimumValue =
    (total * MIN_TILE_WIDTH * MIN_TILE_HEIGHT) / (width * height);
  const children = groups
    .filter((group) => group.value > 0)
    .map((group) => {
      if (!group.children) return group;
      const small = group.children.filter((item) => item.value < minimumValue);
      if (small.length < 2) return group;
      return {
        ...group,
        children: [
          ...group.children.filter((item) => item.value >= minimumValue),
          {
            id: `${group.id}-other`,
            name: `其他${small.length}项`,
            category: group.category,
            value: small.reduce((sum, item) => sum + item.value, 0),
            members: small,
          },
        ],
      };
    });
  const data: ContextChartItem = {
    id: "context",
    name: "上下文",
    category: "preset",
    value: 0,
    children,
  };
  const weights = new Map<string, number>();
  const layout = treemap<ContextChartItem>()
    .tile(treemapSquarify)
    .size([width, height])
    .paddingInner(5);
  const makeRoot = () =>
    layout(
      hierarchy(data)
        .sum((item) =>
          item.children?.length ? 0 : (weights.get(item.id) ?? item.value)
        )
        .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
    );
  let root = makeRoot();
  // Increase only layout weights; labels and percentages retain the original counts.
  for (let pass = 0; pass < 16; pass++) {
    let changed = false;
    for (const node of root.leaves()) {
      const scale = Math.max(
        MIN_TILE_WIDTH / Math.max(1, node.x1 - node.x0),
        MIN_TILE_HEIGHT / Math.max(1, node.y1 - node.y0)
      );
      if (scale > 1.01) {
        weights.set(
          node.data.id,
          (weights.get(node.data.id) ?? node.data.value) * scale * 1.05
        );
        changed = true;
      }
    }
    if (!changed) break;
    root = makeRoot();
  }
  return {
    enlarged: weights.size > 0,
    tiles: root.leaves().map((node) => ({
      ...node.data,
      groupName:
        node.parent?.depth === 1 ? node.parent.data.name : node.data.name,
      x: node.x0,
      y: node.y0,
      width: node.x1 - node.x0,
      height: node.y1 - node.y0,
      percent: (node.data.value / total) * 100,
    })),
  };
}

export function useContextChart(
  contextData: Ref<ContextPreviewData>,
  mode: Ref<ChartMode>,
  isActive: Ref<boolean>
) {
  const chartRef = ref<HTMLDivElement>();
  const size = ref({ width: 0, height: 0 });
  const observer = new ResizeObserver(([entry]) => {
    size.value = {
      width: entry.contentRect.width,
      height: entry.contentRect.height,
    };
  });
  watch(
    [chartRef, isActive],
    ([element, active]) => {
      observer.disconnect();
      if (element && active) {
        size.value = {
          width: element.clientWidth,
          height: element.clientHeight,
        };
        observer.observe(element);
      }
    },
    { flush: "post" }
  );
  onScopeDispose(() => observer.disconnect());
  const groups = computed(() =>
    buildContextChartGroups(contextData.value, mode.value)
  );
  const chartTotal = computed(() =>
    groups.value.reduce((sum, group) => sum + Math.max(0, group.value), 0)
  );
  const chartLayout = computed(() => {
    const { width, height } = size.value;
    if (!isActive.value || width <= 0 || height <= 0 || chartTotal.value === 0)
      return { tiles: [], enlarged: false };
    return layoutContextChart(groups.value, width, height);
  });
  const tiles = computed(() => chartLayout.value.tiles);
  const hasEnlargedTiles = computed(() => chartLayout.value.enlarged);
  return { chartRef, groups, tiles, chartTotal, hasEnlargedTiles };
}
