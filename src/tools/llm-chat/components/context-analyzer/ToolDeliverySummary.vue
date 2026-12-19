<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<template>
  <div class="tool-delivery-summary">
    <el-alert
      v-if="delivery?.conflict"
      title="工具投递需要调整"
      :description="delivery.conflict"
      type="error"
      show-icon
      :closable="false"
    />
    <template v-else-if="delivery">
      <div class="tool-delivery-status">
        <span>{{ chatToolDeliveryLabels[delivery.transport] }}</span>
        <span v-if="delivery.adapterId">
          {{ nativeToolProtocolLabels[delivery.adapterId] }}
          <template v-if="!hideNativeMethodCount">
            · {{ delivery.declarationCount ?? 0 }} 个方法
          </template>
        </span>
        <span v-else-if="delivery.textToolCount !== undefined">
          {{ delivery.textToolCount }} 个方法
        </span>
        <el-tooltip
          v-if="delivery.reason"
          :content="delivery.reason"
          placement="top"
          :show-after="300"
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
    <details v-if="presetConditionSkips?.length" class="preset-condition-skips">
      <summary>
        按工具条件跳过 {{ presetConditionSkips.length }} 条预设消息
      </summary>
      <ul>
        <li v-for="skip in presetConditionSkips" :key="skip.id">
          {{ skip.name || `消息 ${skip.index + 1}` }} ·
          {{ presetToolConditions[skip.condition] }}
        </li>
      </ul>
    </details>
    <details v-if="presetToolWarnings?.length" class="preset-condition-skips">
      <summary>
        预设引用了 {{ presetToolWarnings.length }} 处本轮未投递的方法
      </summary>
      <ul>
        <li
          v-for="warning in presetToolWarnings"
          :key="`${warning.id}:${warning.reference}`"
        >
          {{ warning.name || `消息 ${warning.index + 1}` }} ·
          <code>{{ warning.reference }}</code>
          <div>{{ presetToolWarningHelp[warning.reason] }}</div>
        </li>
      </ul>
    </details>
  </div>
</template>

<script setup lang="ts">
import { InfoFilled } from "@element-plus/icons-vue";
import {
  chatToolDeliveryLabels,
  nativeToolProtocolLabels,
  presetToolConditions,
  presetToolWarningHelp,
  type ChatToolDelivery,
  type PresetConditionSkip,
  type PresetToolWarning,
} from "../../../../shared/chat/tool-delivery";

defineProps<{
  delivery?: ChatToolDelivery;
  presetConditionSkips?: PresetConditionSkip[];
  presetToolWarnings?: PresetToolWarning[];
  hideNativeMethodCount?: boolean;
}>();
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
.preset-condition-skips {
  margin-top: 4px;
  font-size: 13px;
  color: var(--el-text-color-regular);
}
.preset-condition-skips summary {
  cursor: pointer;
}
</style>
