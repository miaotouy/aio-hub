<script setup lang="ts">
import { computed } from "vue";
import GenerationPreparationPanel from "./GenerationPreparationPanel.vue";
import { useLlmChatStore } from "../../stores/llmChatStore";
const chat = useLlmChatStore();
const pending = computed(() => {
  const detail = chat.currentSessionDetail;
  if (!detail) return [];
  const path = new Set<string>();
  for (let id: string | null = detail.activeLeafId; id;) {
    path.add(id);
    id = detail.nodes[id]?.parentId ?? null;
  }
  return [...chat.generationSnapshots.values()].flatMap((run) => {
    if (
      run.sessionId !== detail.id ||
      run.pendingBranch ||
      run.awaitingStart ||
      !["queued", "running"].includes(run.status)
    )
      return [];
    const anchor =
      run.inputNodeIds?.[run.inputNodeIds.length - 1] ??
      run.preparationSourceId ??
      run.branchAnchorId;
    if (!anchor || !path.has(anchor)) return [];
    const message = chat.generationPreparation.get(run.id);
    if (!message && (run.nodeIds.length || !run.deferredAssistant)) return [];
    return [
      {
        id: run.id,
        message:
          message ?? (run.status === "queued" ? "等待发送…" : "正在准备消息…"),
      },
    ];
  });
});
</script>
<template>
  <GenerationPreparationPanel :pending="pending" />
</template>
