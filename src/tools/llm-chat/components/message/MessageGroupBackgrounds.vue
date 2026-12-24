<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  ref,
  watch,
  type ObjectDirective,
} from "vue";
import type { BubbleLayoutConfig } from "@/shared/chat/types/settings";
import type { MessagePresentationGroup } from "../../utils/messagePresentation";

const props = defineProps<{
  groups: MessagePresentationGroup[];
  layout: BubbleLayoutConfig;
  showAvatar: boolean;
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
    ? body.closest<HTMLElement>(".message-slot.grouped-segment")?.dataset
        .groupId
    : undefined;
}
const tracks = computed(() => {
  let count = 0;
  const ranges = props.layout.continuous
    ? props.groups.flatMap((group) => {
        const first = count;
        const ids = group.slotIds ?? group.members.map((member) => member.id);
        count += ids.length;
        return group.members.length > 1 || ids.length > 1
          ? [
              {
                id: group.id,
                role: group.actor.role,
                tailId: ids.join("\0"),
                first,
                last: count - 1,
              },
            ]
          : [];
      })
    : [];
  return { count, ranges };
});

// 每个组框只观察自己的首尾行。行的位置由 subgrid 跟随，统计更新沿用已有观察器。
const active = new Map<
  Element,
  { observer: ResizeObserver; fit: () => void }
>();
let visibility: IntersectionObserver | undefined;

function observeEdges(layer: HTMLElement) {
  const rows = stack.value?.firstElementChild?.children;
  const head = rows?.[Number(layer.dataset.first)] as HTMLElement | undefined;
  const tail = rows?.[Number(layer.dataset.last)];
  const start = head?.querySelector<HTMLElement>(".segment-surface");
  const end = tail?.querySelector<HTMLElement>(".segment-surface");
  if (!head || !tail || !start || !end) return;
  const fit = () => {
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
    layer.toggleAttribute("data-long-group", (b.bottom - a.top) * scale > 2000);
  };
  const observer = new ResizeObserver(fit);
  for (const el of [head, tail, start, end, layer]) observer.observe(el);
  active.set(layer, { observer, fit });
  fit();
}

function stopMeasuring(layer: Element) {
  active.get(layer)?.observer.disconnect();
  active.delete(layer);
}

const vGroupFrame: ObjectDirective<HTMLElement, string> = {
  mounted(layer) {
    visibility ??= new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) stopMeasuring(target);
          else if (target.parentElement === stack.value && !active.has(target))
            observeEdges(target as HTMLElement);
        }
      },
      { rootMargin: "600px" }
    );
    visibility.observe(layer);
  },
  updated(layer, { value, oldValue }) {
    // Vue 按组首复用背景，只有组尾换成了另一条消息才需换绑 DOM。
    if (value !== oldValue && active.has(layer)) {
      stopMeasuring(layer);
      observeEdges(layer);
    }
  },
  unmounted(layer) {
    visibility?.unobserve(layer);
    stopMeasuring(layer);
  },
};
// 对齐和外置头像可能只移动气泡，不改变尺寸。
watch(
  [() => props.layout, () => props.showAvatar],
  () => {
    for (const frame of active.values()) frame.fit();
  },
  { deep: true, flush: "post" }
);
onBeforeUnmount(() => visibility?.disconnect());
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
      v-for="{ id, role, tailId, first, last } in tracks.ranges"
      :key="id"
      v-group-frame="tailId"
      :data-first="first"
      :data-last="last"
      class="group-frame chat-message-group"
      :data-actor-role="role"
      :class="{
        highlighted:
          interactive &&
          (id === hoveredGroup || id === selectedGroup || textGroups?.has(id)),
      }"
      aria-hidden="true"
      :style="{
        gridRow: first + 1 + ' / ' + (last + 2),
        '--_chat-default-radius':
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
  border-radius: var(--chat-message-radius, var(--_chat-default-radius));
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
