<script setup lang="ts">
import GenerationPreparationPanel from "./GenerationPreparationPanel.vue";
import { useLlmChatStore } from "../../stores/llmChatStore";
const chat = useLlmChatStore();
</script>
<template>
  <GenerationPreparationPanel :pending="chat.currentGenerationPreparations" />
</template>
