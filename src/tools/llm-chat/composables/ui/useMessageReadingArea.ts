// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import {
  computed,
  effectScope,
  inject,
  nextTick,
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

export function useMessageBodyPresence(
  anchor: Ref<HTMLElement | null>,
  eager: () => boolean
) {
  const area = inject(rendererReadingAreaKey, undefined);
  const mounted = ref(!area || eager());
  if (area && !mounted.value) {
    const scope = effectScope();
    scope.run(() => {
      const nearby = area.register(anchor);
      if (nearby.value) {
        mounted.value = true;
        scope.stop();
      } else {
        watch(
          () => nearby.value || eager(),
          (needed) => {
            if (!needed) return;
            mounted.value = true;
            scope.stop();
          }
        );
      }
    });
  }
  return mounted;
}

export function useMessageToolbarPresence() {
  const toolbarAnchor = shallowRef<HTMLElement | null>(null);
  const toolbar = shallowRef<{
    interactionActive: boolean;
    openContextMenu: (point: { x: number; y: number }) => void;
  } | null>(null);
  const opening = ref(false);
  const nearby = inject(toolbarReadingAreaKey, undefined)?.(toolbarAnchor);
  const showToolbar = computed(
    () =>
      opening.value ||
      (nearby?.value ?? true) ||
      !!toolbar.value?.interactionActive
  );
  function openContextMenu(point: { x: number; y: number }) {
    if (!toolbarAnchor.value) return false;
    opening.value = true;
    nextTick(() => {
      toolbar.value?.openContextMenu(point);
      opening.value = false;
    });
    return true;
  }
  return { toolbarAnchor, toolbar, showToolbar, openContextMenu };
}

/** Shared warm range; geometry reads use ordered row shells, never skipped rich-text descendants. */
export function provideMessageReadingArea(options: {
  viewport: Ref<HTMLElement | null>;
  rows: Ref<HTMLElement | null>;
  active: Readonly<Ref<boolean>>;
  all?: () => boolean;
  focus?: Readonly<Ref<Element | null>>;
  selection?: Readonly<Ref<Range | null>>;
}) {
  const entries = new Map<
    HTMLElement,
    { row: Element; nearby: Ref<boolean>; includeAll: boolean }
  >();
  let frame: number | undefined;
  let visible = new Set<Element>();
  function includes(row: Element, includeSelection: boolean) {
    const focus = options.focus?.value;
    return (
      visible.has(row) ||
      (!!focus && row.contains(focus)) ||
      (includeSelection &&
        (!!options.all?.() || !!options.selection?.value?.intersectsNode(row)))
    );
  }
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
    visible = new Set<Element>([rows[rows.length - 1]]);
    for (let index = low; index < rows.length; index++) {
      const row = rows[index];
      if (row.getBoundingClientRect().top > endY) break;
      visible.add(row);
    }
    const membership = new Map<Element, boolean>();
    for (const [anchor, entry] of entries) {
      // Teleported actions can move from an inner step to the outer footer.
      entry.row = anchor.closest(".message-slot") ?? anchor;
      if (!entry.includeAll) {
        entry.nearby.value = includes(entry.row, false);
        continue;
      }
      let nearby = membership.get(entry.row);
      if (nearby === undefined) {
        nearby = includes(entry.row, true);
        membership.set(entry.row, nearby);
      }
      entry.nearby.value = nearby;
    }
  }
  function register(element: Ref<HTMLElement | null>, includeAll = true) {
    const nearby = ref(includeAll && !!options.all?.());
    const stop = watch(
      element,
      (value, old) => {
        if (old) entries.delete(old);
        if (value) {
          const row = value.closest(".message-slot") ?? value;
          entries.set(value, { row, nearby, includeAll });
          // A body created during this frame starts with its row's reading state.
          nearby.value = includes(row, includeAll);
        }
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
      // Selection boundaries can move while the Range object stays the same.
      ...(options.selection ? [options.selection] : []),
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
