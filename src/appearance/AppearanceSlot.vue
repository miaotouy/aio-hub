<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, inject, ref, watchEffect } from "vue";
import { useElementSize } from "@vueuse/core";
import type { SlotId } from "@/shared/chat/appearance";
import { sessionKey } from "./session";
import { resolveLayer } from "./compile";
import AppearanceLayer from "./AppearanceLayer.vue";
const props = defineProps<{ name: SlotId; railCollapsed?: boolean }>();
const session = inject(sessionKey, null);
const frame = ref<HTMLElement>();
const { width } = useElementSize(frame);
const rail = computed(() => props.name === "shell.rail.bottom");
const flow = computed(() => rail.value || props.name.startsWith("pane.start."));
const items = computed(
  () =>
    session?.ir.value.layers.filter(
      (item) => (item.patch?.slot ?? item.layer.slot) === props.name
    ) ?? []
);
if (session?.edit) {
  const edit = session.edit;
  watchEffect(() => {
    if (items.value.some((item) => item.key === edit.selected()))
      edit.measure(width.value);
  });
}
const layers = computed(() => {
  if (!session || (rail.value && !session.ir.value.allowShell)) return [];
  const view = {
    activity: session.activity(),
    interactions: session.interactions(),
    dark: session.dark(),
    width: width.value,
    detached: session.detached,
    railCollapsed: props.railCollapsed,
  };
  return items.value
    .map((item) => ({ item, value: resolveLayer(item, view) }))
    .filter(
      ({ value }) =>
        value.visible && (!rail.value || session.resolve(value.source))
    );
});
const extent = computed(() => {
  const size = Math.max(0, ...layers.value.map(({ value }) => value.extent));
  return rail.value ? `calc(var(--rail-cap) * ${size / 100})` : `${size}%`;
});
</script>
<template>
  <div
    v-if="session"
    ref="frame"
    class="chat-decoration"
    :class="[`chat-${name.replaceAll('.', '-')}`, { 'chat-flow-slot': flow }]"
    :data-slot="name"
    :data-activity="session.activity()"
    v-bind="session.interactionAttrs.value"
    :inert="!session.edit"
    aria-hidden="true"
    :style="[
      flow ? { flexBasis: extent } : undefined,
      rail ? session.ir.value.variables : undefined,
    ]"
    :data-collapsed="rail ? railCollapsed : undefined"
  >
    <AppearanceLayer
      v-for="{ item, value } in layers"
      :key="item.key"
      :item="item"
      :value="value"
    />
  </div>
</template>
<style>
:where(.chat-decoration) {
  position: absolute;
  inset: 0;
  pointer-events: none;
  user-select: none;
  border-radius: inherit;
  isolation: isolate;
}
:where(.chat-decoration[data-slot$=".background"]) {
  z-index: -1;
  overflow: clip;
}
:where(.chat-decoration[data-slot$=".foreground"]) {
  z-index: 3;
  overflow: clip;
}
:where(
  .chat-decoration[data-slot$=".top"],
  .chat-decoration[data-slot$=".bottom"]
) {
  z-index: 1;
}
:where(.chat-flow-slot) {
  position: relative;
  inset: auto;
  flex: 0 1 auto;
  min-height: 0;
  overflow: clip;
}
/* 模块栏保留主页、扩展、一行工具和底部操作。空框保持可测宽度。 */
:where(.chat-shell-rail-bottom) {
  --rail-cap: 180px;
  max-height: clamp(0px, 100% - 260px, var(--rail-cap));
}
:where(.chat-shell-rail-bottom[data-collapsed="true"]) {
  --rail-cap: 64px;
}
:where(.chat-flow-slot:empty:not(.chat-shell-rail-bottom)) {
  display: none;
}
:where(.chat-pane-start-bottom) {
  margin-top: auto;
}
@container (max-height:345px) {
  .chat-pane-start .chat-flow-slot {
    display: none;
  }
}
</style>
