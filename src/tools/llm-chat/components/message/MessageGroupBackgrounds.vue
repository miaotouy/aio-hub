<script setup lang="ts">
import { computed, ref, watchPostEffect } from "vue";
import type { BubbleLayoutConfig } from "@/shared/chat/types/settings";
import type { MessagePresentationGroup } from "../../utils/messagePresentation";

const props = defineProps<{
  groups: MessagePresentationGroup[];
  layout: BubbleLayoutConfig;
  interactive?: boolean;
  selectedGroup?: string;
  textGroups?: ReadonlySet<string>;
}>();
const stack = ref<HTMLElement>();
const hoveredGroup = ref<string>();
function updateHover(target: EventTarget | null) {
  if (!props.interactive || !tracks.value.ranges.length) return;
  const body = target instanceof Element && target.closest(".message-body");
  hoveredGroup.value = body
    ? body.closest<HTMLElement>(".grouped-segment")?.dataset.groupId
    : undefined;
}
const tracks = computed(() => {
  let count = 0;
  const ranges = props.layout.continuous
    ? props.groups.flatMap((group) => {
        const first = count;
        count += group.members.length;
        return group.members.length > 1
          ? [{ id: group.id, first, last: count - 1 }]
          : [];
      })
    : [];
  return { count, ranges };
});

// 网格自动跟随组内每条消息的高度，只需从背景四边扣掉头像、外置头和组尾操作区。
watchPostEffect((onCleanup) => {
  const host = stack.value;
  const rows = host?.firstElementChild?.children;
  const { ranges } = tracks.value;
  if (!host || !rows || !ranges.length) return;
  const layers = host.querySelectorAll<HTMLElement>(":scope > .group-frame");
  const active = new Map<Element, ResizeObserver>();
  const visibility = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) {
          active.get(target)?.disconnect();
          active.delete(target);
          continue;
        }
        if (active.has(target)) continue;
        const layer = target as HTMLElement;
        const { first, last } = ranges[Number(layer.dataset.index)];
        const head = rows[first] as HTMLElement;
        const tail = rows[last] as HTMLElement;
        const start = head.querySelector<HTMLElement>(".segment-surface")!;
        const end = tail.querySelector<HTMLElement>(".segment-surface")!;
        function fit() {
          const row = head.getBoundingClientRect();
          if (!row.width) return;
          const scale = head.offsetWidth / row.width;
          const a = start.getBoundingClientRect();
          const b = end.getBoundingClientRect();
          const frame = layer.getBoundingClientRect();
          const inset = [
            a.top - frame.top,
            frame.right - a.right,
            frame.bottom - b.bottom,
            a.left - frame.left,
          ]
            .map((value) => value * scale + "px")
            .join(" ");
          layer.style.setProperty("--surface-inset", inset);
          layer.toggleAttribute(
            "data-long-group",
            (b.bottom - a.top) * scale > 2000
          );
        }
        const observer = new ResizeObserver(fit);
        for (const el of [head, tail, start, end, layer]) observer.observe(el);
        active.set(layer, observer);
        fit();
      }
    },
    { rootMargin: "600px" }
  );
  layers.forEach((layer) => visibility.observe(layer));
  onCleanup(() => {
    visibility.disconnect();
    active.forEach((observer) => observer.disconnect());
  });
});
</script>

<template>
  <div
    ref="stack"
    class="message-stack"
    :class="{ 'has-group-blur': tracks.ranges.length }"
    :style="{ '--rows': tracks.count }"
    @pointerover="updateHover($event.target)"
    @pointerleave="hoveredGroup = undefined"
  >
    <slot />
    <div
      v-for="({ id, first, last }, index) in tracks.ranges"
      :key="id"
      :data-index="index"
      class="group-frame"
      :class="{
        highlighted:
          interactive &&
          (id === hoveredGroup || id === selectedGroup || textGroups?.has(id)),
      }"
      aria-hidden="true"
      :style="{
        gridRow: first + 1 + ' / ' + (last + 2),
        borderRadius:
          (layout.mode === 'bubble' ? layout.borderRadius : 8) + 'px',
      }"
    >
      <div class="group-blur" />
    </div>
  </div>
</template>

<style scoped>
.message-stack.has-group-blur {
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}
.has-group-blur > :deep(.chat-message-rows) {
  display: grid;
  grid-template-rows: subgrid;
  grid-template-columns: minmax(0, 1fr);
  grid-column: 1;
  grid-row: 1 / span var(--rows);
}
.group-frame {
  position: absolute;
  grid-column: 1;
  inset: 0;
  pointer-events: none;
}
.group-blur,
.group-frame.highlighted::after {
  position: absolute;
  inset: var(--surface-inset, 0);
  border-radius: inherit;
}
.group-blur {
  z-index: -1;
  backdrop-filter: blur(var(--chat-message-bg-blur, var(--ui-blur)));
}
.group-frame.highlighted::after {
  content: "";
  z-index: 21;
  border: max(1px, var(--border-width)) solid var(--primary-color);
}
[data-long-group] > .group-blur {
  overflow: clip;
  backdrop-filter: none;
}
[data-long-group] > .group-blur::before {
  /* 长消息只模糊视口附近的一块壁纸，滚动时采样边缘留在屏外。 */
  --blur: var(--chat-message-bg-blur, var(--ui-blur));
  --margin: calc(3 * var(--blur));
  content: "";
  display: block;
  position: sticky;
  top: calc(-1 * var(--margin));
  height: min(100%, var(--group-blur-window, calc(100vh + 2 * var(--margin))));
  backdrop-filter: blur(var(--blur));
}
</style>
