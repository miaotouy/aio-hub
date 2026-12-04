<script setup lang="ts">
import { computed } from "vue";
import { LoaderCircle } from "lucide-vue-next";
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
  <div
    v-for="run in pending"
    :key="run.id"
    class="preparation-status"
    role="status"
    aria-live="polite"
  >
    <LoaderCircle :size="14" class="preparation-spinner" aria-hidden="true" />
    <span>{{ run.message }}</span>
  </div>
</template>
<style scoped>
.preparation-status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 12px;
  color: var(--text-color-light);
}
.preparation-spinner {
  animation: preparation-spin 1s linear infinite;
}
@keyframes preparation-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .preparation-spinner {
    animation: none;
  }
}
</style>
