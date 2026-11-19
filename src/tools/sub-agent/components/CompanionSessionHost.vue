<!-- Copyright 2025-2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import LazyPanelHost from "@/components/common/LazyPanelHost.vue";
import { useBackgroundTaskSync } from "../composables/useBackgroundTaskSync";
import { computed } from "vue";
import { useChatWorkspace } from "@/tools/llm-chat/composables/ui/useChatWorkspace";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";

// The shared task observer remains available while this view is closed.
useBackgroundTaskSync();
const workspace = useChatWorkspace();
const bus = useWindowSyncBus();
const panels = computed(() =>
  Object.values(workspace.workspaceUi.value.sessions)
    .flatMap((session) => session.panels)
    .filter(
      (panel) =>
        panel.placement === "pip" && panel.windowLabel === bus.windowLabel
    )
);
const loadView = () => import("./CompanionSessionPip.vue");
function closePip() {
  const panel = panels.value[0];
  if (panel) workspace.closePanel(panel.id, panel.sourceSessionId);
}
</script>

<template>
  <LazyPanelHost
    :open="panels.length > 0"
    :loader="loadView"
    title="伴随会话"
    :panels="panels"
    @close="closePip"
  />
</template>
