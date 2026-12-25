<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, inject, ref } from "vue";
import { useElementSize } from "@vueuse/core";
import type { SlotId } from "@/shared/chat/appearance";
import { sessionKey } from "./session";
import { resolveLayer } from "./compile";
import AppearanceLayer from "./AppearanceLayer.vue";
const props = defineProps<{ name: SlotId }>();
const session = inject(sessionKey, null);
const frame = ref<HTMLElement>();
const { width } = useElementSize(frame);
const flow = computed(() => props.name.startsWith("pane.start."));
const layers = computed(() => {
  if (!session) return [];
  const view = {
    activity: session.activity(),
    dark: session.dark(),
    width: width.value,
    detached: session.detached,
  };
  return session.ir.value.layers
    .filter((item) => (item.patch?.slot ?? item.layer.slot) === props.name)
    .map((item) => ({ item, value: resolveLayer(item, view) }))
    .filter(({ value }) => value.visible);
});
const extent = computed(
  () => `${Math.max(0, ...layers.value.map(({ value }) => value.extent))}%`
);
</script>
<template>
  <div
    v-if="session"
    ref="frame"
    class="chat-decoration"
    :class="[`chat-${name.replaceAll('.', '-')}`, { 'chat-flow-slot': flow }]"
    :data-slot="name"
    :data-activity="session.activity()"
    :inert="!session.edit"
    aria-hidden="true"
    :style="flow ? { flexBasis: extent } : undefined"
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
:where(.chat-flow-slot:empty) {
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
