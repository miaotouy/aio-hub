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
import {
  backendSubAgentsClient,
  subAgentTasks,
} from "@/services/backend-sub-agents-client";
import { backendChatGenerationClient } from "@/services/backend-chat-generation-client";
import { useLlmChatStore } from "@/tools/llm-chat/stores/llmChatStore";
import type { SubAgentTaskSnapshot } from "@/shared/runtime/sub-agents";
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";
import { readCompanionResult } from "./companionTaskResult";

/** Each view observes its explicit child and task; main-chat selection stays independent. */
export function useCompanionSessionContent(
  context: MaybeRefOrGetter<{ childSessionId: string; taskId?: string }>
) {
  const store = useLlmChatStore();
  const taskSnapshot = shallowRef<SubAgentTaskSnapshot | null>(null);
  const generation = shallowRef<ChatGenerationSnapshot>();
  const taskRequest = ref<string>();
  const isLoading = ref(false);
  const errorMessage = ref<string | null>(null);
  const childSessionId = computed(() => toValue(context).childSessionId);
  const sessionIndex = computed(() =>
    store.getSessionIndexById(childSessionId.value)
  );
  const sessionDetail = computed(() =>
    store.getSessionDetailById(childSessionId.value)
  );
  const result = computed(() =>
    readCompanionResult(generation.value, sessionDetail.value?.nodes)
  );
  const messages = computed(() => {
    if (!toValue(context).taskId)
      return store.getActivePathBySessionId(childSessionId.value);
    const nodes = sessionDetail.value?.nodes;
    const run = generation.value;
    if (!run || !nodes) return [];
    return [
      ...new Set([...(run.userNodeId ? [run.userNodeId] : []), ...run.nodeIds]),
    ]
      .map((id) => nodes[id])
      .filter((node) => !!node);
  });
  let version = 0;
  let disposed = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  async function refresh() {
    const ticket = ++version;
    const { childSessionId: id, taskId } = toValue(context);
    isLoading.value = taskId
      ? !taskSnapshot.value
      : !store.getSessionDetailById(id);
    errorMessage.value = null;
    try {
      const task =
        taskId && taskRequest.value === undefined
          ? await backendSubAgentsClient.get(taskId, true)
          : undefined;
      if (disposed || ticket !== version) return;
      const observed = taskId ? subAgentTasks.getSnapshot(taskId) : undefined;
      const known = task ?? taskSnapshot.value;
      const snapshot =
        observed && (!known || observed.seq >= known.seq) ? observed : known;
      if (snapshot && snapshot.childSessionId !== id)
        throw new Error("找不到该子会话中的任务");
      const [detail, generations] = await Promise.all([
        store.refreshObservedSession(id),
        snapshot?.generationId &&
        !(
          generation.value?.id === snapshot.generationId &&
          taskSnapshot.value?.state === "completed"
        )
          ? backendChatGenerationClient.list(id)
          : Promise.resolve(null),
      ]);
      if (disposed || ticket !== version) return;
      if (task) taskRequest.value = task.request ?? "";
      if (generations)
        generation.value = generations.find(
          (item) => item.id === snapshot?.generationId
        );
      taskSnapshot.value = snapshot;
      if (!detail && !snapshot)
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
      if (!snapshot || snapshot.seq === taskSnapshot.value?.seq || refreshTimer)
        return;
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
    [childSessionId, () => toValue(context).taskId],
    () => {
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
      taskSnapshot.value = null;
      taskRequest.value = undefined;
      generation.value = undefined;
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
    taskRequest,
    sessionIndex,
    sessionDetail,
    messages,
    result,
    isLoading,
    errorMessage,
    refresh,
  };
}
