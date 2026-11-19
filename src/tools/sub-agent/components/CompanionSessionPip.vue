<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import DraggablePanel from "@/components/common/DraggablePanel.vue";
import CompanionSessionPanel from "./CompanionSessionPanel.vue";
import { useChatWorkspace } from "@/tools/llm-chat/composables/ui/useChatWorkspace";
import type { ChatPanelDescriptor } from "@/tools/llm-chat/types/workspace";
const props = defineProps<{ panels: ChatPanelDescriptor[] }>();
const workspace = useChatWorkspace();
const panel = computed(() => props.panels[0]);
const visible = computed({
  get: () => !!panel.value,
  set: (open) => {
    if (!open && panel.value)
      workspace.closePanel(panel.value.id, panel.value.sourceSessionId);
  },
});
</script>
<template>
  <DraggablePanel
    v-if="panel"
    v-model="visible"
    :title="panel.title || '子会话'"
    width="420px"
    height="560px"
    persistence-key="companion-session-pip"
  >
    <CompanionSessionPanel
      :key="`${panel.sourceSessionId}:${panel.id}`"
      :panel="panel"
    />
  </DraggablePanel>
</template>
