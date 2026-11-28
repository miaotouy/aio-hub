// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import {
  computed,
  inject,
  onMounted,
  onBeforeUnmount,
  onScopeDispose,
  provide,
  ref,
  shallowRef,
  watch,
  type InjectionKey,
  type Ref,
} from "vue";
import {
  rendererReadingAreaKey,
  type RendererReadingArea,
} from "@/tools/rich-text-renderer/composables/useRendererDisplay";

const READING_MARGIN = 600;
const toolbarReadingAreaKey: InjectionKey<RendererReadingArea["register"]> =
  Symbol("message-toolbar-reading-area");

export function useMessageToolbarPresence() {
  const toolbarAnchor = shallowRef<HTMLElement | null>(null);
  const toolbar = shallowRef<{ interactionActive: boolean } | null>(null);
  const nearby = inject(toolbarReadingAreaKey, undefined)?.(toolbarAnchor);
  const showToolbar = computed(
    () => (nearby?.value ?? true) || !!toolbar.value?.interactionActive
  );
  return { toolbarAnchor, toolbar, showToolbar };
}

/** Shared warm range; geometry reads use ordered row shells, never skipped rich-text descendants. */
export function provideMessageReadingArea(options: {
  viewport: Ref<HTMLElement | null>;
  rows: Ref<HTMLElement | null>;
  active: Readonly<Ref<boolean>>;
  all?: () => boolean;
  focus?: Readonly<Ref<Element | null>>;
}) {
  const entries = new Map<
    HTMLElement,
    { row: Element; nearby: Ref<boolean>; includeAll: boolean }
  >();
  let frame: number | undefined;
  function refresh() {
    if (options.active.value && frame === undefined)
      frame = requestAnimationFrame(flush);
  }
  function flush() {
    frame = undefined;
    const viewport = options.viewport.value;
    const rows = options.rows.value?.children;
    if (!options.active.value || !viewport || !rows?.length) return;
    const area = viewport.getBoundingClientRect();
    if (area.height <= 0 || area.width <= 0) return;
    const startY = area.top - READING_MARGIN,
      endY = area.bottom + READING_MARGIN;
    let low = 0,
      high = rows.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (rows[mid].getBoundingClientRect().bottom < startY) low = mid + 1;
      else high = mid;
    }
    const visible = new Set<Element>([rows[rows.length - 1]]);
    for (let index = low; index < rows.length; index++) {
      const row = rows[index];
      if (row.getBoundingClientRect().top > endY) break;
      visible.add(row);
    }
    const all = !!options.all?.();
    const focus = options.focus?.value;
    for (const entry of entries.values())
      entry.nearby.value =
        (entry.includeAll && all) ||
        visible.has(entry.row) ||
        (!!focus && entry.row.contains(focus));
  }
  function register(element: Ref<HTMLElement | null>, includeAll = true) {
    const nearby = ref(includeAll && !!options.all?.());
    const stop = watch(
      element,
      (value, old) => {
        if (old) entries.delete(old);
        if (value)
          entries.set(value, {
            row: value.closest(".message-slot") ?? value,
            nearby,
            includeAll,
          });
        refresh();
      },
      { immediate: true, flush: "post" }
    );
    onScopeDispose(() => {
      stop();
      if (element.value) entries.delete(element.value);
    });
    return nearby;
  }
  const area: RendererReadingArea = { reservesRowGeometry: true, register };
  provide(rendererReadingAreaKey, area);
  // Selecting text warms the message bodies, without mounting historical actions.
  provide(toolbarReadingAreaKey, (element) => register(element, false));
  watch(
    [
      options.viewport,
      options.rows,
      options.active,
      () => options.all?.(),
      () => options.focus?.value,
    ],
    refresh,
    {
      flush: "post",
    }
  );
  onMounted(() => window.addEventListener("resize", refresh));
  onBeforeUnmount(() => {
    window.removeEventListener("resize", refresh);
    if (frame !== undefined) cancelAnimationFrame(frame);
    entries.clear();
  });
  return { ...area, refresh };
}
