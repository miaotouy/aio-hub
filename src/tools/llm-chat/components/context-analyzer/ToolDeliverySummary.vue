<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<template>
  <div class="tool-delivery-summary">
    <el-alert
      v-if="delivery.conflict"
      title="工具投递需要调整"
      :description="delivery.conflict"
      type="error"
      show-icon
      :closable="false"
    />
    <template v-else>
      <div class="tool-delivery-status">
        <span>{{ chatToolDeliveryLabels[delivery.transport] }}</span>
        <span v-if="delivery.adapterId">
          {{ nativeToolProtocolLabels[delivery.adapterId] }} ·
          {{ delivery.declarationCount ?? 0 }} 个方法
        </span>
        <el-tooltip
          v-if="delivery.reason"
          :content="delivery.reason"
          placement="top"
        >
          <button
            class="tool-delivery-info"
            type="button"
            aria-label="查看工具投递依据"
          >
            <el-icon><InfoFilled /></el-icon>
          </button>
        </el-tooltip>
      </div>
      <el-alert
        v-if="delivery.warning"
        :title="delivery.warning"
        type="warning"
        :closable="false"
      />
    </template>
  </div>
</template>

<script setup lang="ts">
import { InfoFilled } from "@element-plus/icons-vue";
import {
  chatToolDeliveryLabels,
  nativeToolProtocolLabels,
  type ChatToolDelivery,
} from "../../../../shared/chat/tool-delivery";

defineProps<{ delivery: ChatToolDelivery }>();
</script>

<style scoped>
.tool-delivery-summary {
  padding: 8px 12px;
  border-bottom: 1px solid var(--el-border-color-light);
}
.tool-delivery-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--el-text-color-regular);
}
.tool-delivery-info {
  border: 0;
  background: transparent;
  color: var(--el-text-color-secondary);
  padding: 2px;
  line-height: 1;
}
</style>
