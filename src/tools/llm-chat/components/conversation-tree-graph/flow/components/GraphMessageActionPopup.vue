<script setup lang="ts">
import { computed, ref } from "vue";
import { useResizeObserver } from "@vueuse/core";
import { X } from "lucide-vue-next";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { MessageAction } from "@/shared/content-transform";
import GraphMessageActions from "./GraphMessageActions.vue";

const props = defineProps<{
  message: ChatMessageNode;
  name: string;
  actions: MessageAction[];
  anchor: { x: number; y: number; width: number; height: number };
  viewportSize: { width: number; height: number };
}>();
const emit = defineEmits<{ close: [] }>();
const root = ref<HTMLElement>();
const popupHeight = ref(160);
useResizeObserver(root, ([entry]) => {
  popupHeight.value = entry.contentRect.height;
});
const style = computed(() => {
  const width = Math.min(400, Math.max(0, props.viewportSize.width - 24));
  const left = Math.max(
    12,
    Math.min(props.anchor.x, props.viewportSize.width - width - 12)
  );
  const below = props.anchor.y + props.anchor.height + 10;
  const top =
    below + popupHeight.value <= props.viewportSize.height - 12
      ? below
      : props.anchor.y - popupHeight.value - 10;
  return {
    width: `${width}px`,
    left: `${left}px`,
    top: `${Math.max(12, Math.min(top, props.viewportSize.height - popupHeight.value - 12))}px`,
    maxHeight: `${Math.max(80, props.viewportSize.height - 24)}px`,
  };
});
</script>

<template>
  <section
    ref="root"
    class="graph-message-action-popup nodrag nopan nowheel"
    :style="style"
    role="dialog"
    :aria-label="`${name}的消息选项`"
    @pointerdown.stop
    @click.stop
    @dblclick.stop
    @contextmenu.stop
    @keydown.esc.stop.prevent="emit('close')"
    @keydown.enter.stop
    @keydown.space.stop
    @keydown.delete.stop
    @keydown.backspace.stop
  >
    <header>
      <span>{{ name }} · 消息选项</span>
      <button
        type="button"
        class="close-options"
        aria-label="关闭消息选项"
        @click="emit('close')"
      >
        <X :size="14" />
      </button>
    </header>
    <GraphMessageActions :message="message" :actions="actions" full />
  </section>
</template>

<style scoped>
.graph-message-action-popup {
  position: absolute;
  z-index: 20;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  color: var(--text-color);
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  box-shadow: var(--el-box-shadow-light);
  overflow: auto;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
}
header span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.close-options {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 4px;
  color: var(--text-color-light);
  background: transparent;
  cursor: pointer;
}
.close-options:hover {
  color: var(--text-color);
  background: var(--container-bg);
}
</style>
