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
  <div class="vcp-role-fence">
    <div class="vcp-role-badge">
      <component
        :is="roleIcon"
        class="role-icon"
        :size="14"
        aria-hidden="true"
      />
      <span class="role-name">{{ badgeLabel }}</span>
      <div v-if="!closed" class="pending-indicator">
        <Loader2 class="spinning" :size="10" />
      </div>
    </div>
    <div
      v-if="(isToolSummary && visibleSummaryItems.length) || batchDisplay"
      class="vcp-role-content"
    >
      <VcpToolNode
        v-for="(result, index) in batchDisplay?.results"
        :key="index"
        :node-id="`${nodeId}:result:${index}`"
        :disclosure-path="`${disclosurePath ?? nodeId}/result/${index}`"
        :tool_name="result.tool_name"
        :status="result.statusKind"
        :result-content="result.resultContent"
        :raw="result.raw"
        command=""
        :args="{}"
        :closed="true"
        :is-result="true"
      />
      <div
        v-if="visibleSummaryItems.length"
        class="summary-item-list"
        aria-label="本轮工具调用摘要"
      >
        <div
          v-for="(item, index) in visibleSummaryItems"
          :key="`${item.label}-${index}`"
          class="summary-item"
          :class="`summary-item-${item.status}`"
          :title="item.label"
        >
          <span class="summary-item-name">{{ item.toolName }}</span>
          <span class="summary-item-status">{{ item.statusLabel }}</span>
        </div>
      </div>
    </div>
    <div v-else-if="isToolBatch" class="vcp-role-content">
      <div class="tool-batch-content">{{ batchContent?.trim() }}</div>
    </div>
    <div v-else class="vcp-role-content">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import VcpToolNode from "./VcpToolNode.vue";
import { parseVcpToolMessageDisplay } from "../../utils/vcpToolBatchDisplay";
import {
  User,
  Bot,
  ShieldCheck,
  Loader2,
  ClipboardList,
} from "lucide-vue-next";

const props = defineProps<{
  nodeId: string;
  disclosurePath?: string;
  role: "user" | "assistant" | "system";
  variant?: "tool_summary" | "tool_batch";
  batchContent?: string;
  summaryItems?: Array<{
    label: string;
    toolName: string;
    status: "success" | "error" | "info";
    statusLabel: string;
  }>;
  closed: boolean;
}>();

const isToolSummary = computed(() => props.variant === "tool_summary");
const isToolBatch = computed(() => props.variant === "tool_batch");
const batchDisplay = computed(() => {
  if (!isToolBatch.value || !props.closed) return;
  const content = props.batchContent?.trim();
  if (!content) return;
  const [block] = parseVcpToolMessageDisplay(content).blocks;
  // This node already owns the outer envelope. Nested envelopes remain literal.
  if (block?.content === content && block.calls.length) return block;
});
const visibleSummaryItems = computed(() =>
  isToolBatch.value
    ? (batchDisplay.value?.summaryItems ?? [])
    : (props.summaryItems ?? [])
);

const roleLabel = computed(() => {
  if (isToolBatch.value) return props.closed ? "工具返回" : "工具返回 · 未完成";
  if (isToolSummary.value) return "本轮工具调用摘要";

  switch (props.role) {
    case "user":
      return "User";
    case "assistant":
      return "Assistant";
    case "system":
      return "System";
    default:
      return props.role;
  }
});

const badgeLabel = computed(() =>
  isToolSummary.value || isToolBatch.value
    ? roleLabel.value
    : `VCP ${roleLabel.value}`
);

const roleIcon = computed(() => {
  if (isToolSummary.value || isToolBatch.value) return ClipboardList;

  switch (props.role) {
    case "user":
      return User;
    case "assistant":
      return Bot;
    case "system":
      return ShieldCheck;
    default:
      return Bot;
  }
});
</script>

<style scoped>
.vcp-role-badge {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: var(--message-summary-height, 26px);
  color: var(--text-color-light);
  font-size: 0.9em;
}

.pending-indicator {
  display: inline-flex;
  color: var(--primary-color);
}

@media (prefers-reduced-motion: no-preference) {
  .spinning {
    animation: spin 1.5s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
}

.vcp-role-content {
  min-width: 0;
  margin-inline-start: 7px;
  padding-inline-start: 14px;
  border-inline-start: 1px solid var(--border-color);
  max-height: 1200px;
  overflow-y: auto;
}

.vcp-role-content:has(.capture-expanded) {
  max-height: none;
}

.tool-batch-content {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.summary-item-list {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 16px;
  padding-block: 2px;
  font-size: 0.9em;
}

.summary-item {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  max-width: 100%;
}

.summary-item-name {
  overflow-wrap: anywhere;
}

.summary-item-status {
  flex: none;
  color: var(--text-color-light);
}

.summary-item-success .summary-item-status {
  color: var(--el-color-success);
}

.summary-item-error .summary-item-status {
  color: var(--el-color-danger);
}
</style>
