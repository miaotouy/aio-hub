<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onBeforeUnmount } from "vue";
const props = defineProps<{
  methods: { name: string }[];
  enabledCount: number;
  isEnabled: (name: string) => boolean;
}>();
const emit = defineEmits<{
  set: [names: string[], enabled: boolean];
  commit: [];
}>();
function setAll(enabled: boolean) {
  emit(
    "set",
    props.methods.map((m) => m.name),
    enabled
  );
  emit("commit");
}
let drag: { id: number; enabled: boolean; x: number; y: number } | undefined;
function finish() {
  if (!drag) return;
  drag = undefined;
  window.removeEventListener("blur", finish);
  emit("commit");
}
onBeforeUnmount(finish);
function start(e: PointerEvent) {
  const button = (e.target as Element).closest<HTMLElement>(
    "[data-method-toggle]"
  );
  const name = button?.dataset.methodToggle;
  if (!name || drag || e.button !== 0 || !e.isPrimary) return;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  drag = {
    id: e.pointerId,
    enabled: !props.isEnabled(name),
    x: e.clientX,
    y: e.clientY,
  };
  window.addEventListener("blur", finish);
  emit("set", [name], drag.enabled);
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return;
  if (!(e.buttons & 1)) return finish();
  const root = e.currentTarget as HTMLElement;
  const dx = e.clientX - drag.x,
    dy = e.clientY - drag.y;
  // 快速划过多个开关时，在两次指针事件之间补点。
  const steps = Math.ceil(Math.hypot(dx, dy) / 8);
  const names = new Set<string>();
  for (let i = 1; i <= steps; i++) {
    const button = document
      .elementFromPoint(drag.x + (dx * i) / steps, drag.y + (dy * i) / steps)
      ?.closest<HTMLElement>("[data-method-toggle]");
    const name = button?.dataset.methodToggle;
    if (
      button &&
      name &&
      root.contains(button) &&
      props.isEnabled(name) !== drag.enabled
    )
      names.add(name);
  }
  drag.x = e.clientX;
  drag.y = e.clientY;
  if (names.size) emit("set", [...names], drag.enabled);
}
function click(e: MouseEvent) {
  const name = (e.target as Element).closest<HTMLElement>(
    "[data-method-toggle]"
  )?.dataset.methodToggle;
  if (name && !e.detail) {
    emit("set", [name], !props.isEnabled(name));
    emit("commit");
  }
}
</script>
<template>
  <div
    @pointerdown="start"
    @pointermove="move"
    @pointerup.self="finish"
    @pointercancel.self="finish"
    @lostpointercapture.self="finish"
    @click.capture="click"
  >
    <div class="method-batch">
      <span>方法管理</span
      ><el-button
        link
        type="primary"
        size="small"
        :disabled="enabledCount === methods.length"
        @click="setAll(true)"
        >全部开启</el-button
      ><el-button
        link
        type="primary"
        size="small"
        :disabled="!enabledCount"
        @click="setAll(false)"
        >全部关闭</el-button
      >
    </div>
    <slot />
  </div>
</template>
<style scoped>
.method-batch {
  display: flex;
  align-items: center;
  gap: 8px;
  grid-column: 1/-1;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 4px;
}
.method-batch span {
  margin-right: auto;
}
.method-batch .el-button {
  margin: 0;
}
:deep([data-method-toggle]) {
  touch-action: none;
  user-select: none;
  border: 0;
  background: transparent;
  padding: 0;
}
</style>
