// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  computed,
  ref,
  shallowRef,
  toValue,
  watch,
  onScopeDispose,
  type MaybeRefOrGetter,
} from "vue";
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import { backendChatGenerationClient } from "@/services/backend-chat-generation-client";
import { useLlmChatStore } from "@/tools/llm-chat/stores/llmChatStore";
import type { SubAgentTaskSnapshot } from "@/shared/runtime/sub-agents";
import type { ChatMessageNode } from "@/shared/chat/types/message";

/** Each view observes its explicit child and task; main-chat selection stays independent. */
export function useCompanionSessionContent(
  context: MaybeRefOrGetter<{ childSessionId: string; taskId?: string }>
) {
  const store = useLlmChatStore();
  const taskSnapshot = shallowRef<SubAgentTaskSnapshot | null>(null);
  const isLoading = ref(false);
  const errorMessage = ref<string | null>(null);
  const taskNodeIds = ref<string[]>([]);
  const childSessionId = computed(() => toValue(context).childSessionId);
  const sessionIndex = computed(() =>
    store.getSessionIndexById(childSessionId.value)
  );
  const sessionDetail = computed(() =>
    store.getSessionDetailById(childSessionId.value)
  );
  const messages = computed<ChatMessageNode[]>(() => {
    const nodes = sessionDetail.value?.nodes;
    const leaf = [...taskNodeIds.value].reverse().find((id) => nodes?.[id]);
    if (!nodes || !leaf)
      return store.getActivePathBySessionId(childSessionId.value);
    const path: ChatMessageNode[] = [];
    let node: ChatMessageNode | undefined = nodes[leaf];
    while (node) {
      path.unshift(node);
      node = node.parentId ? nodes[node.parentId] : undefined;
    }
    return path.filter((item) => item.id !== sessionDetail.value?.rootNodeId);
  });
  let version = 0;
  let disposed = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  async function refresh() {
    const ticket = ++version;
    const { childSessionId: id, taskId } = toValue(context);
    isLoading.value = !store.getSessionDetailById(id);
    errorMessage.value = null;
    try {
      if (taskId && !subAgentTasks.getSnapshot(taskId))
        await subAgentTasks.ensure(taskId).catch(() => {});
      const snapshot = taskId
        ? (subAgentTasks.getSnapshot(taskId) ?? null)
        : null;
      const [detail, generations] = await Promise.all([
        store.refreshObservedSession(id),
        snapshot?.generationId
          ? backendChatGenerationClient.list(id)
          : Promise.resolve([]),
      ]);
      if (disposed || ticket !== version) return;
      taskSnapshot.value = snapshot;
      const generation = generations.find(
        (item) => item.id === snapshot?.generationId
      );
      taskNodeIds.value = generation?.nodeIds ?? [];
      if (!detail)
        errorMessage.value = "子会话数据加载失败，请重试或打开完整会话";
    } catch (error) {
      if (!disposed && ticket === version)
        errorMessage.value =
          error instanceof Error ? error.message : "子会话加载失败，请重试";
    } finally {
      if (!disposed && ticket === version) isLoading.value = false;
    }
  }
  const unsubscribe = subAgentTasks.subscribe(
    () => {
      const taskId = toValue(context).taskId;
      const snapshot = taskId ? subAgentTasks.getSnapshot(taskId) : null;
      if (snapshot?.seq === taskSnapshot.value?.seq || refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        void refresh();
      }, 350);
    },
    () => {
      const id = toValue(context).taskId;
      return id ? [id] : [];
    }
  );
  watch(
    () => [childSessionId.value, toValue(context).taskId],
    () => {
      taskNodeIds.value = [];
      void refresh();
    },
    { immediate: true }
  );
  onScopeDispose(() => {
    disposed = true;
    version++;
    clearTimeout(refreshTimer);
    unsubscribe();
  });
  return {
    childSessionId,
    taskSnapshot,
    sessionIndex,
    sessionDetail,
    messages,
    isLoading,
    errorMessage,
    refresh,
  };
}
