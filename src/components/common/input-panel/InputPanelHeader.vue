<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<script setup lang="ts">
import { inject } from "vue";
import { inputPanelHeaderKey } from "@/composables/useInputPanel";

defineProps<{ actions?: boolean }>();
const target = inject(inputPanelHeaderKey, null);
</script>

<template>
  <Teleport v-if="target" defer :to="target + (actions ? '-actions' : '-tools')"
    ><slot
  /></Teleport>
  <slot v-else />
</template>
