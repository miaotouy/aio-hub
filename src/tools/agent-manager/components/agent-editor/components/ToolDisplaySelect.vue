<!-- Copyright 2026 miaotouy(Github@miaotouy)
     SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import type {
  FailureDisplayMode,
  RecordDisplayMode,
} from "@/shared/chat/tool-display";

type DisplayMode = RecordDisplayMode | FailureDisplayMode;
defineProps<{
  modelValue?: DisplayMode;
  kind: "tool" | "record" | "failure";
  inheritLabel: string;
}>();
const emit = defineEmits<{
  "update:modelValue": [value: DisplayMode | undefined];
}>();
</script>

<template>
  <el-select
    :model-value="
      modelValue === 'writing' && kind !== 'record'
        ? 'inherit'
        : (modelValue ?? 'inherit')
    "
    @update:model-value="
      emit('update:modelValue', $event === 'inherit' ? undefined : $event)
    "
  >
    <el-option :label="inheritLabel" value="inherit" />
    <el-option label="展开" value="expanded" />
    <el-option label="折叠" value="collapsed" />
    <el-option v-if="kind === 'record'" label="书写时展开" value="writing" />
    <el-option v-if="kind === 'failure'" label="错误摘要" value="summary" />
  </el-select>
</template>
