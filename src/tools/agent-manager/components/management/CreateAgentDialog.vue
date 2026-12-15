<!-- Copyright 2025-2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import type { AgentPreset } from "@/shared/agents/types";
import AgentTemplateLibrary from "./AgentTemplateLibrary.vue";

defineProps<{ visible: boolean }>();
const emit = defineEmits<{
  "update:visible": [value: boolean];
  "create-from-preset": [preset: AgentPreset];
  "create-from-blank": [];
}>();

function create(preset?: AgentPreset) {
  if (preset) emit("create-from-preset", preset);
  else emit("create-from-blank");
  emit("update:visible", false);
}
</script>

<template>
  <BaseDialog
    :model-value="visible"
    @update:model-value="(value: boolean) => emit('update:visible', value)"
    title="创建新智能体"
    width="1020px"
    max-width="94vw"
    height="75vh"
  >
    <template #content>
      <AgentTemplateLibrary v-if="visible" @select="create" @blank="create()" />
    </template>
  </BaseDialog>
</template>
