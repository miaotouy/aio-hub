<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, inject, shallowRef } from "vue";
import type { Placement } from "@/shared/chat/appearance";
import { editablePlacement, type LayerIR } from "./compile";
import { sessionKey } from "./session";
const props = defineProps<{ item: LayerIR; value: Placement }>();
const session = inject(sessionKey)!;
const edit = session.edit;
const selected = computed(() => edit?.selected() === props.item.key);
const url = computed(() => session.resolve(props.value.source));
const position = computed(() => {
  const v = props.value;
  const x = v.align === "left" ? 0 : v.align === "center" ? 50 : 100;
  const y = v.vertical === "top" ? 0 : v.vertical === "center" ? 50 : 100;
  return {
    "--_w": v.width,
    "--_h": v.height,
    "--_x": x + "%",
    "--_y": y + "%",
    "--_offset-x": v.insetX,
    "--_offset-y": v.insetY,
    "--_dx": v.dx + "px",
    "--_dy": v.dy + "px",
    "--_origin": `${v.align} ${v.vertical}`,
    "--_image-origin": `${v.flip ? 100 - x : x}% ${y}%`,
    "--_rotate": v.rotation + "deg",
    "--_scale": v.scale / 100,
    "--_flip": v.flip ? -1 : 1,
    "--_opacity": v.opacity / 100,
    "--_fit": v.fit,
    "--_mask": v.fade
      ? `linear-gradient(black ${100 - v.fade}%, transparent)`
      : "none",
  };
});
const input = computed(() =>
  editablePlacement(props.item, edit?.variant() ?? "")
);
function dragTarget() {
  const { slot, align, vertical } = props.value;
  return [edit?.target(), slot, align, vertical].join("/");
}
let drag:
  | {
      id: number;
      target: string;
      x: number;
      y: number;
      factorX: number;
      factorY: number;
      base: Placement;
    }
  | undefined;
const delta = shallowRef<{ dx: number; dy: number }>();
function start(e: PointerEvent) {
  if (!edit || !e.isPrimary || e.button !== 0) return;
  const el = e.currentTarget as HTMLElement;
  const frame = el.parentElement!;
  const rect = frame.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const large = box.width * box.height > (rect.width * rect.height) / 2;
  const wasSelected = selected.value;
  edit.pick(props.item.key);
  if (
    (!wasSelected && (large || edit.variant())) ||
    !rect.width ||
    !rect.height
  )
    return;
  el.setPointerCapture(e.pointerId);
  drag = {
    id: e.pointerId,
    target: dragTarget(),
    x: e.clientX,
    y: e.clientY,
    factorX: frame.offsetWidth / rect.width,
    factorY: frame.offsetHeight / rect.height,
    base: input.value,
  };
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return;
  delta.value = {
    dx: Math.round(drag.base.dx + (e.clientX - drag.x) * drag.factorX),
    dy: Math.round(drag.base.dy + (e.clientY - drag.y) * drag.factorY),
  };
}
function cancel() {
  drag = undefined;
  delta.value = undefined;
}
function end(e: PointerEvent) {
  if (!edit || drag?.id !== e.pointerId) return;
  if (drag.target === dragTarget() && selected.value && delta.value)
    edit.adjust(props.item.key, delta.value);
  cancel();
}
function wheel(e: WheelEvent) {
  if (!selected.value || !edit || !e.deltaY) return;
  e.preventDefault();
  edit.adjust(props.item.key, {
    scale: Math.max(
      5,
      Math.min(400, input.value.scale - Math.sign(e.deltaY) * 5)
    ),
  });
}
</script>
<template>
  <div
    class="chat-layer"
    :class="{ 'is-editable': !!edit, 'is-picked': selected }"
    :data-layer="item.layer.id"
    :data-source="item.owner"
    :style="[
      position,
      delta ? { '--_dx': delta.dx + 'px', '--_dy': delta.dy + 'px' } : {},
    ]"
    @pointerdown="start"
    @pointermove="move"
    @pointerup="end"
    @pointercancel="cancel"
    @lostpointercapture="cancel"
    @wheel="wheel"
  >
    <div class="chat-layer-transform">
      <img
        v-if="url"
        :src="url"
        alt=""
        draggable="false"
        class="chat-layer-content"
      />
    </div>
  </div>
</template>
<style>
:where(.chat-layer) {
  position: absolute;
  left: calc(var(--_x) + var(--_offset-x));
  top: calc(var(--_y) + var(--_offset-y));
  width: var(--layer-width, var(--_w));
  height: var(--layer-height, var(--_h));
  translate: calc(var(--_dx) - var(--_x)) calc(var(--_dy) - var(--_y));
  opacity: var(--layer-opacity, var(--_opacity));
  pointer-events: none;
}
:where(.chat-layer-transform) {
  width: 100%;
  height: 100%;
  transform-origin: var(--_origin);
  transform: rotate(var(--_rotate)) scale(var(--_scale));
  mask-image: var(--_mask);
}
:where(.chat-layer-content) {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: var(--_fit);
  transform: scaleX(var(--_flip));
  object-position: var(--_image-origin);
  pointer-events: none;
}
.chat-layer.is-editable {
  pointer-events: auto;
  cursor: grab;
  touch-action: none;
}
.chat-layer.is-picked {
  outline: 2px solid var(--primary-color);
  outline-offset: -1px;
  z-index: 1;
}
.chat-layer.is-picked:active {
  cursor: grabbing;
}
</style>
