<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import ApprovalModelSettings from "./ApprovalModelSettings.vue";
defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ "update:modelValue": [value: boolean] }>();
const editor = ref<InstanceType<typeof ApprovalModelSettings>>();
</script>
<template>
  <BaseDialog
    :model-value="modelValue"
    title="审批模型设置"
    width="680px"
    max-width="94vw"
    max-height="88vh"
    :before-close="async () => (await editor?.canClose()) ?? true"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <ApprovalModelSettings v-if="modelValue" ref="editor" />
  </BaseDialog>
</template>
