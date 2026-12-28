<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import type { ToolCallConfig } from "@/shared/agents/types";
import type { MethodMetadata } from "@/services/types";
import { isAgentMethodEnabled } from "@/shared/tool-calling/method-policy";
import { methodDelivery } from "@/shared/tool-calling/native-directory";
import type { MethodDeliveryPreference } from "./methodDeliveryPreference";

const props = defineProps<{
  config: ToolCallConfig;
  toolId: string;
  method: MethodMetadata;
}>();
const emit = defineEmits<{ change: [value: MethodDeliveryPreference] }>();
const modelValue = computed(() =>
  isAgentMethodEnabled(props.config, props.toolId, props.method.name)
    ? methodDelivery(props.toolId, props.method, props.config)
    : "off"
);
const options = [
  { value: "off", label: "关闭" },
  { value: "deferred", label: "按需" },
  { value: "always", label: "常驻" },
] as const;
</script>

<template>
  <el-select
    class="method-delivery"
    size="small"
    :aria-label="`${method.displayName || method.name}投递方式`"
    :model-value="modelValue"
    @update:model-value="emit('change', $event)"
  >
    <el-option
      v-for="option in options"
      :key="option.value"
      :value="option.value"
      :label="option.label"
    />
  </el-select>
</template>

<style scoped>
.method-delivery {
  width: 82px;
}
</style>
