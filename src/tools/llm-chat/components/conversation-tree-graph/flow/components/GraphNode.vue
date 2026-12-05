<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<template>
  <div
    class="node-wrapper"
    @mouseenter="showMenubar"
    @mouseleave="scheduleHideMenubar"
    @focusin="showMenubar"
    @focusout="handleFocusOut"
  >
    <div
      :class="[
        'graph-node',
        { 'is-compact-density': compact },
        { 'active-leaf': data.isActiveLeaf },
        { 'is-disabled': !data.isEnabled },
        { 'is-compression': data.isCompressionNode },
        { 'is-compression-expanded': data.isExpanded },
        { 'connection-target': isTarget },
        { 'connection-valid': isTarget && isTargetValid },
        { 'connection-invalid': isTarget && !isTargetValid },
      ]"
      :style="nodeStyle"
    >
      <!-- 顶部：树结构入边的目标连接点 -->
      <Handle type="target" :position="Position.Top" />

      <!-- 节点内容 -->
      <GraphNodeGroupContent
        v-if="data.group && data.group.members.length > 1"
        :data="data"
        :compact="compact"
        @select-member="emit('select-member', $event)"
        @toggle-process="emit('toggle-process', $event)"
      />
      <GraphNodeContent
        v-else
        :compact="compact"
        :data="data"
        :message="message"
        @toggle-expand="emit('toggle-expand')"
      />

      <!-- 底部：树结构出边的源连接点 -->
      <Handle type="source" :position="Position.Bottom" />
    </div>

    <!-- 悬浮操作栏 -->
    <button
      v-if="readonly && isMenubarMounted"
      type="button"
      class="readonly-details"
      @click.stop="handleViewDetail"
    >
      查看详情
    </button>
    <GraphNodeMenubar
      v-else-if="isMenubarMounted"
      :message-id="actionId"
      :scope-label="scopeLabel"
      :is-enabled="
        actionMember ? actionMember.isEnabled !== false : actionData.isEnabled
      "
      :is-active-leaf="actionData.isActiveLeaf"
      :role="actionData.role"
      :model-id="actionData.modelId"
      :profile-id="actionData.profileId"
      @copy="handleCopy"
      @toggle-enabled="handleToggleEnabled"
      @delete="handleDelete"
      @view-detail="(event: MouseEvent) => handleViewDetail(event)"
      @regenerate="handleRegenerate"
      @create-branch="handleCreateBranch"
      @interaction-active-change="handleMenubarInteractionActiveChange"
      @screenshot="emit('screenshot', actionId)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from "vue";
import { Handle, Position } from "@vue-flow/core";
import type { GraphNodeData as NodeData } from "../composables/graphNodeTypes";
import GraphNodeGroupContent from "./GraphNodeGroupContent.vue";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import GraphNodeContent from "./GraphNodeContent.vue";
import GraphNodeMenubar from "./GraphNodeMenubar.vue";

interface Props {
  id: string;
  data: NodeData;
  message?: ChatMessageNode;
  isConnecting: boolean;
  readonly?: boolean;
  compact?: boolean;
  isTarget: boolean;
  isTargetValid: boolean;
}

interface Emits {
  (e: "copy", memberId: string): void;
  (e: "toggle-enabled", memberId: string): void;
  (e: "delete", memberId: string): void;
  (e: "view-detail", memberId: string, event: MouseEvent): void;
  (
    e: "regenerate",
    memberId: string,
    options?: { modelId?: string; profileId?: string }
  ): void;
  (e: "create-branch", memberId: string): void;
  (e: "toggle-expand"): void;
  (e: "screenshot", memberId: string): void;
  (e: "select-member", memberId: string): void;
  (e: "toggle-process", slotId: string): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();
const actionId = computed(() => props.data.selectedMemberId ?? props.id);
const actionMember = computed(
  () =>
    props.data.memberData?.find((m) => m.message.id === actionId.value)
      ?.message ?? props.message
);
const actionData = computed(
  () =>
    props.data.memberData?.find((m) => m.message.id === actionId.value)?.data ??
    props.data
);
const scopeLabel = computed(() =>
  props.data.group && props.data.group.members.length > 1
    ? "分段 " +
      (props.data.group.members.findIndex((m) => m.id === actionId.value) + 1) +
      "/" +
      props.data.group.members.length
    : undefined
);
const isMenubarMounted = ref(false);
const isMenubarInteractionActive = ref(false);
let hideMenubarTimer: ReturnType<typeof setTimeout> | null = null;

const clearMenubarHideTimer = () => {
  if (hideMenubarTimer) {
    clearTimeout(hideMenubarTimer);
    hideMenubarTimer = null;
  }
};

const showMenubar = () => {
  clearMenubarHideTimer();
  isMenubarMounted.value = true;
};

const scheduleHideMenubar = () => {
  if (isMenubarInteractionActive.value) return;

  clearMenubarHideTimer();
  hideMenubarTimer = setTimeout(() => {
    if (isMenubarInteractionActive.value) return;

    isMenubarMounted.value = false;
    hideMenubarTimer = null;
  }, 160);
};

const handleMenubarInteractionActiveChange = (active: boolean) => {
  isMenubarInteractionActive.value = active;
  if (active) {
    showMenubar();
  } else {
    scheduleHideMenubar();
  }
};

const handleFocusOut = (event: FocusEvent) => {
  const currentTarget = event.currentTarget;
  const relatedTarget = event.relatedTarget;

  if (
    currentTarget instanceof HTMLElement &&
    relatedTarget instanceof Node &&
    currentTarget.contains(relatedTarget)
  ) {
    return;
  }

  scheduleHideMenubar();
};

onUnmounted(() => {
  clearMenubarHideTimer();
});

const nodeStyle = computed(() => {
  const style: { backgroundColor: string; borderColor?: string } = {
    backgroundColor: props.data.colors.background,
  };
  // 当节点不是当前活动分支时，才应用数据驱动的边框颜色
  // 活动分支的边框颜色由 CSS class (.active-leaf) 控制
  if (!props.data.isActiveLeaf) {
    style.borderColor = props.data.colors.border;
  }
  return style;
});

// 事件处理
const handleCopy = () => emit("copy", actionId.value);
const handleToggleEnabled = () => emit("toggle-enabled", actionId.value);
const handleDelete = () => emit("delete", actionId.value);
const handleViewDetail = (event: MouseEvent) =>
  emit("view-detail", actionId.value, event);
const handleRegenerate = (
  options?: { modelId?: string; profileId?: string },
  memberId = actionId.value
) => emit("regenerate", memberId, options);
const handleCreateBranch = () => emit("create-branch", actionId.value);
</script>

<style scoped>
.readonly-details {
  position: absolute;
  inset-block-end: 100%;
  inset-inline-end: 0;
  background: var(--card-bg);
  border: 1px solid var(--border-color);
  color: var(--text-color);
  border-radius: 4px;
  cursor: pointer;
}

.node-wrapper {
  position: relative;
}

/* 扩大悬停触发区域 */
.node-wrapper::after {
  content: "";
  position: absolute;
  left: -8px;
  right: -8px;
  top: -8px;
  bottom: -56px; /* 覆盖到 menubar 区域 */
  pointer-events: none;
}

.graph-node {
  position: relative;
  padding: 16px;
  padding-bottom: 24px; /* 为下方的 menubar 留出空间 */
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  min-width: 200px;
  max-width: 300px;
  cursor: pointer;
  transition: all 0.2s ease;
}

.graph-node:hover {
  border-color: var(--primary-color);
}

.graph-node.active-leaf {
  border-width: 3px;
  border-color: var(--el-color-warning);
}

.graph-node.is-disabled {
  opacity: 0.6;
  filter: grayscale(0.8);
}

.graph-node.is-disabled :deep(.node-preview) {
  color: var(--el-text-color-secondary);
}

.graph-node.connection-valid {
  /* 有效目标：绿色边框 + 多层光晕 + 背景高亮 */
  border-color: var(--el-color-success);
  box-shadow:
    0 0 0 1px var(--el-color-success),
    0 0 16px 4px color-mix(in srgb, var(--el-color-success) 40%, transparent),
    inset 0 0 20px color-mix(in srgb, var(--el-color-success) 15%, transparent);
  background-color: color-mix(
    in srgb,
    var(--el-color-success) 8%,
    var(--card-bg)
  );
}

.graph-node.connection-invalid {
  /* 无效目标：红色边框 + 多层光晕 + 警告背景 */
  border-color: var(--el-color-danger);
  box-shadow:
    0 0 0 1px var(--el-color-danger),
    0 0 16px 4px color-mix(in srgb, var(--el-color-danger) 50%, transparent),
    inset 0 20px color-mix(in srgb, var(--el-color-danger) 10%, transparent);
  background-color: color-mix(
    in srgb,
    var(--el-color-danger) 5%,
    var(--card-bg)
  );
}

/* 压缩节点样式 */
.graph-node.is-compression {
  border-style: dashed;
  background-color: var(--bg-color-soft);
}

.graph-node.is-compression:hover {
  border-color: var(--primary-color);
  background-color: var(--card-bg);
}

.graph-node.is-compression-expanded {
  border-style: solid;
  border-color: var(--primary-color-light);
}
.graph-node.is-compact-density {
  min-width: 184px;
  max-width: 264px;
  padding: 10px 12px 12px;
}
</style>
