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
  <div class="node-wrapper">
    <div
      :class="[
        'graph-node',
        `role-${data.role}`,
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
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { Handle, Position } from "@vue-flow/core";
import type { GraphNodeData as NodeData } from "../composables/graphNodeTypes";
import GraphNodeGroupContent from "./GraphNodeGroupContent.vue";
import GraphNodeContent from "./GraphNodeContent.vue";
import { resolveGraphNodeWidth } from "../composables/graphNodeMetrics";

interface Props {
  id: string;
  data: NodeData;
  message?: ChatMessageNode;
  isConnecting: boolean;
  compact?: boolean;
  isTarget: boolean;
  isTargetValid: boolean;
}
const props = defineProps<Props>();
const emit = defineEmits<{
  (e: "toggle-expand"): void;
  (e: "select-member", memberId: string): void;
  (e: "toggle-process", slotId: string): void;
}>();
const nodeStyle = computed(() => ({
  backgroundColor: props.data.colors.background,
  borderColor: props.data.colors.border,
  width: `${resolveGraphNodeWidth(props.data.nodeWidth, !!props.compact)}px`,
}));
</script>

<style scoped>
.node-wrapper {
  position: relative;
}

.graph-node {
  position: relative;
  box-sizing: border-box;
  padding: 12px 14px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 10px;
  background-color: var(--card-bg);
  /* 壁纸主题下卡片表面是半透明的，模糊保证正文可读 */
  backdrop-filter: blur(var(--ui-blur));
  cursor: pointer;
  transition:
    border-color 0.16s ease,
    box-shadow 0.16s ease,
    background-color 0.16s ease;
}

/* 角色强调：顶部一小段色条，长度固定，不参与卡片尺寸计算 */
.graph-node::before {
  content: "";
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 14px;
  width: 28px;
  height: 2px;
  border-end-start-radius: 2px;
  border-end-end-radius: 2px;
  background: var(--node-accent, transparent);
  opacity: 0.85;
  pointer-events: none;
}

.graph-node.role-user {
  --node-accent: var(--el-color-primary);
}

.graph-node.role-assistant {
  --node-accent: var(--el-color-success);
}

.graph-node.role-system {
  --node-accent: var(--el-color-warning);
}

.graph-node.role-tool {
  --node-accent: var(--el-color-info);
}

.graph-node:hover {
  border-color: color-mix(
    in srgb,
    var(--primary-color) 42%,
    var(--border-color)
  );
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
}

/* 当前分支末端：内描边，避免 3px 边框挤压内容 */
.graph-node.active-leaf {
  box-shadow: inset 0 0 0 2px var(--el-color-warning);
}

/* 活动节点由橙色内描边承担状态，让出角色色条保持边框完整 */
.graph-node.active-leaf::before {
  display: none;
}

.graph-node.active-leaf:hover {
  box-shadow:
    inset 0 0 0 2px var(--el-color-warning),
    0 2px 8px rgba(0, 0, 0, 0.08);
}

.graph-node.is-disabled {
  opacity: 0.55;
  filter: grayscale(1);
  --node-accent: transparent;
}

.graph-node.is-disabled :deep(.node-preview) {
  color: var(--text-color-light);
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
  background-color: var(--container-bg);
}

.graph-node.is-compression::before {
  display: none;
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
  padding: 10px 12px;
  border-radius: 9px;
}

.graph-node.is-compact-density::before {
  inset-inline-start: 12px;
  width: 22px;
}

/* 连接点保持轻量，仅作为树脊上的锚点 */
.graph-node :deep(.vue-flow__handle) {
  width: 7px;
  height: 7px;
  min-width: 0;
  min-height: 0;
  background: var(--container-bg);
  border: 1px solid var(--border-color);
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease;
}

.graph-node:hover :deep(.vue-flow__handle) {
  border-color: var(--primary-color);
}
</style>
