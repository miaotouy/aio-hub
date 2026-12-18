// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, watch } from "vue";
import { useResizeObserver } from "@vueuse/core";

// 切换作品、显示工作稿按钮或缩窄窗口后，保留选中标签和它的关闭按钮。
export function useCanvasTabStrip(selection: () => string | null) {
  const strip = ref<HTMLElement>();
  function reveal() {
    strip.value
      ?.querySelector('button[aria-pressed="true"]')
      ?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  watch(selection, reveal, { flush: "post" });
  useResizeObserver(strip, reveal);
  function scrollTabs(event: WheelEvent) {
    if (!strip.value || Math.abs(event.deltaX) >= Math.abs(event.deltaY))
      return;
    strip.value.scrollLeft += event.deltaY;
  }
  return { strip, scrollTabs };
}
