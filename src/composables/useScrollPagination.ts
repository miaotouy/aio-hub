// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { usePageActivity } from "./usePageActivity";
import { nextTick, watch, type Ref } from "vue";
import { useResizeObserver } from "@vueuse/core";

/** 首屏由调用方加载；视口补页由有此需求的列表显式开启。 */
export function useScrollPagination(options: {
  canLoadMore: () => boolean;
  loadMore: () => void | Promise<void>;
  distance?: number;
  fillViewport?: {
    element: Readonly<Ref<HTMLElement | null | undefined>>;
    itemCount: () => number;
    onError: (error: unknown) => void;
  };
}) {
  const active = usePageActivity();
  let pending = false;
  let previousTop = 0;
  const canLoad = (element: HTMLElement) =>
    active.value &&
    !pending &&
    element.clientHeight > 0 &&
    options.canLoadMore();
  async function load(element: HTMLElement) {
    if (!canLoad(element)) return false;
    pending = true;
    try {
      await options.loadMore();
      return true;
    } finally {
      pending = false;
    }
  }
  const fill = options.fillViewport;
  let filling = false;
  async function fillViewport() {
    if (!fill || filling) return;
    filling = true;
    try {
      await nextTick();
      let element: HTMLElement | null | undefined;
      while (
        (element = fill.element.value) &&
        canLoad(element) &&
        element.scrollHeight <= element.clientHeight
      ) {
        const count = fill.itemCount();
        if (!(await load(element))) break;
        await nextTick();
        if (fill.itemCount() <= count) break;
      }
    } catch (error) {
      fill.onError(error);
    } finally {
      filling = false;
    }
  }
  if (fill) {
    watch(
      [fill.element, fill.itemCount, options.canLoadMore, active],
      () => void fillViewport(),
      { flush: "post", immediate: true }
    );
    useResizeObserver(fill.element, () => void fillViewport());
  }
  return async (event: Event) => {
    const element = event.currentTarget as HTMLElement;
    const top = element.scrollTop;
    const movedDown = top > previousTop;
    previousTop = top;
    if (
      !canLoad(element) ||
      !movedDown ||
      top <= 0 ||
      element.scrollHeight - top - element.clientHeight >
        (options.distance ?? 80)
    )
      return;
    await load(element);
    await fillViewport();
  };
}
