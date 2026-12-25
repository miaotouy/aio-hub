<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<template>
  <div class="graph-node-toolbar-layer">
    <div
      v-if="target"
      v-show="visible"
      ref="toolbarRef"
      class="graph-node-toolbar"
      :class="{ 'is-readonly': readonly }"
      :style="toolbarStyle"
      role="toolbar"
      aria-label="节点操作"
    >
      <button
        v-if="readonly"
        type="button"
        class="readonly-details"
        @click.stop="emit('view-detail', target.id, $event)"
      >
        查看详情
      </button>
      <GraphNodeMenubar
        v-else
        :message-id="target.id"
        :scope-label="target.scopeLabel"
        :is-enabled="target.isEnabled"
        :is-active-leaf="target.data.isActiveLeaf"
        :role="target.data.role"
        :model-id="target.data.modelId"
        :profile-id="target.data.profileId"
        @copy="emit('copy', target.id)"
        @toggle-enabled="emit('toggle-enabled', target.id)"
        @delete="emit('delete', target.id)"
        @view-detail="
          (event: MouseEvent) => emit('view-detail', target!.id, event)
        "
        @regenerate="handleRegenerate"
        @create-branch="emit('create-branch', target.id)"
        @screenshot="(...args) => emit('screenshot', target!.id, ...args)"
        @interaction-active-change="setInteractionActive"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import type { ScreenshotSelection } from "@/tools/llm-chat/components/screenshot/useMessageSelection";
import { computed, onUnmounted, ref, watch, type CSSProperties } from "vue";
import { useEventListener } from "@vueuse/core";
import { useVueFlow } from "@vue-flow/core";
import type { ChatSessionDetail } from "@/shared/chat/session";
import type { GraphNodeData } from "../composables/graphNodeTypes";
import GraphNodeMenubar from "./GraphNodeMenubar.vue";

const props = defineProps<{
  graphRoot: HTMLElement | null;
  session: ChatSessionDetail | null;
  readonly?: boolean;
}>();
const emit = defineEmits<{
  (e: "copy", id: string): void;
  (e: "toggle-enabled", id: string): void;
  (e: "delete", id: string): void;
  (e: "view-detail", id: string, event: MouseEvent): void;
  (
    e: "regenerate",
    id: string,
    options?: { modelId?: string; profileId?: string }
  ): void;
  (e: "create-branch", id: string): void;
  (e: "screenshot", id: string, picks?: ScreenshotSelection): void;
}>();

const { findNode, viewport } = useVueFlow();
const toolbarRef = ref<HTMLElement>();
const activeNodeId = ref<string>();
const visible = ref(false);
// 菜单和异步弹窗期间同时锁定卡片与组内消息，关闭后再跟随鼠标。
const interactionActive = ref(false);
const lockedMessageId = ref<string>();
const toolbarOwner = Symbol("toolbar");
type Owner = string | typeof toolbarOwner | undefined;
let pointerOwner: Owner;
let focusOwner: Owner;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

const activeNode = computed(() =>
  activeNodeId.value ? findNode<GraphNodeData>(activeNodeId.value) : undefined
);
const target = computed(() => {
  const node = activeNode.value;
  if (!node) return;
  const id = lockedMessageId.value ?? node.data.selectedMemberId ?? node.id;
  const member = node.data.memberData?.find((m) => m.message.id === id);
  const message = member?.message ?? props.session?.nodes[id];
  const members = node.data.group?.members;
  return {
    id,
    data: member?.data ?? node.data,
    isEnabled: message ? message.isEnabled !== false : node.data.isEnabled,
    scopeLabel:
      members && members.length > 1
        ? `分段 ${members.findIndex((m) => m.id === id) + 1}/${members.length}`
        : undefined,
  };
});
const toolbarStyle = computed<CSSProperties>(() => {
  const node = activeNode.value;
  if (!node) return {};
  const { x, y, zoom } = viewport.value;
  const position = node.computedPosition;
  const { width, height } = node.dimensions;
  // 保留原来随画布缩放、在常用缩放范围内保持按钮尺寸的行为。
  const scale = zoom * Math.max(0.5, Math.min(2, 1 / zoom));
  return {
    left: `${x + (position.x + width * (props.readonly ? 1 : 0.5)) * zoom}px`,
    top: `${y + (position.y + (props.readonly ? -8 : height + 8)) * zoom}px`,
    transform: props.readonly
      ? `translate(-100%, -100%) scale(${scale})`
      : `translateX(-50%) scale(${scale})`,
  };
});

function clearHideTimer() {
  clearTimeout(hideTimer);
  hideTimer = undefined;
}

function ownerOf(element: EventTarget | null): Owner {
  if (!(element instanceof Element)) return;
  if (toolbarRef.value?.contains(element)) return toolbarOwner;
  const node = element.closest<HTMLElement>(".vue-flow__node-custom[data-id]");
  if (node && props.graphRoot?.contains(node)) return node.dataset.id;
}

function hasToolbarKeyboardFocus() {
  return (
    focusOwner === toolbarOwner &&
    !!toolbarRef.value?.querySelector(":focus-visible")
  );
}

function activate(owner: Owner) {
  if (!owner) return;
  clearHideTimer();
  if (owner !== toolbarOwner) {
    if (interactionActive.value || hasToolbarKeyboardFocus()) return;
    activeNodeId.value = owner;
  }
  visible.value = true;
}

function scheduleHide() {
  clearHideTimer();
  hideTimer = setTimeout(() => {
    hideTimer = undefined;
    if (
      interactionActive.value ||
      pointerOwner === toolbarOwner ||
      hasToolbarKeyboardFocus() ||
      (activeNodeId.value &&
        (pointerOwner === activeNodeId.value ||
          focusOwner === activeNodeId.value))
    )
      return;
    // 保留同一个工具栏实例，下次悬停只更新目标和位置。
    visible.value = false;
  }, 160);
}

useEventListener(
  () => props.graphRoot,
  "pointerover",
  (event) => {
    pointerOwner = ownerOf(event.target);
    activate(pointerOwner);
  }
);
useEventListener(
  () => props.graphRoot,
  "pointerout",
  (event) => {
    pointerOwner = ownerOf(event.relatedTarget);
    if (pointerOwner) activate(pointerOwner);
    else scheduleHide();
  }
);
useEventListener(
  () => props.graphRoot,
  "focusin",
  (event) => {
    focusOwner = ownerOf(event.target);
    activate(focusOwner);
  }
);
useEventListener(
  () => props.graphRoot,
  "focusout",
  (event) => {
    focusOwner = ownerOf(event.relatedTarget);
    if (focusOwner) activate(focusOwner);
    else scheduleHide();
  }
);

function setInteractionActive(active: boolean) {
  if (active) {
    lockedMessageId.value = target.value?.id;
    interactionActive.value = true;
    clearHideTimer();
  } else {
    interactionActive.value = false;
    lockedMessageId.value = undefined;
    activate(
      hasToolbarKeyboardFocus() ? focusOwner : (pointerOwner ?? focusOwner)
    );
    scheduleHide();
  }
}

function handleRegenerate(
  options?: { modelId?: string; profileId?: string },
  id = target.value?.id
) {
  if (id) emit("regenerate", id, options);
}

function reset() {
  clearHideTimer();
  visible.value = false;
  activeNodeId.value = undefined;
  lockedMessageId.value = undefined;
  interactionActive.value = false;
  pointerOwner = undefined;
  focusOwner = undefined;
}
watch(() => props.session?.id, reset);
watch(
  () => activeNode.value?.id,
  (id) => {
    if (!id) reset();
  }
);
onUnmounted(clearHideTimer);
</script>

<style scoped>
.graph-node-toolbar-layer {
  position: absolute;
  inset: 0;
  z-index: 10;
  overflow: hidden;
  pointer-events: none;
}
.graph-node-toolbar {
  position: absolute;
  transform-origin: center top;
  pointer-events: auto;
}
.graph-node-toolbar.is-readonly {
  transform-origin: right bottom;
}
.readonly-details {
  background: var(--container-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: 1px solid var(--border-color);
  color: var(--text-color);
  border-radius: 4px;
  cursor: pointer;
  white-space: nowrap;
}
</style>
