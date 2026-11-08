// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, ref, shallowRef } from "vue";
import type {
  ChatPipelineSettings,
  ChatPipelineSettingsSave,
  ChatPipelineSettingsSnapshot,
} from "@/shared/runtime/chat-pipeline-settings";
interface Client {
  read(): Promise<ChatPipelineSettingsSnapshot>;
  save(command: ChatPipelineSettingsSave): Promise<{ revision: string }>;
}
/** Editable settings projection. The window never registers executable processors. */
export function createContextPipelineState(
  client: Client,
  onError: (error: unknown) => void
) {
  const snapshot = shallowRef<ChatPipelineSettingsSnapshot | null>(null);
  const draft = ref<ChatPipelineSettings | null>(null);
  const loading = ref(false),
    saving = ref(false),
    error = ref("");
  const pending = shallowRef<ChatPipelineSettingsSave | null>(null);
  let stopped = false,
    requested = 0,
    reread = false,
    reading: Promise<boolean> | undefined;
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
  function accept(value: ChatPipelineSettingsSnapshot) {
    snapshot.value = value;
    draft.value = clone(value.settings);
    error.value = "";
  }
  function report(cause: unknown) {
    if (stopped) return;
    error.value =
      cause instanceof Error
        ? cause.message
        : "上下文管道配置暂时无法保存，请重试或重新加载";
    onError(cause);
  }
  function refresh(discardDraft = false): Promise<boolean> {
    if (stopped) return Promise.resolve(false);
    if (saving.value || (pending.value && !discardDraft)) {
      reread = true;
      return Promise.resolve(false);
    }
    if (discardDraft) pending.value = null;
    requested++;
    if (reading) return reading;
    loading.value = true;
    reading = (async () => {
      try {
        let version: number, value: ChatPipelineSettingsSnapshot;
        do {
          version = requested;
          value = await client.read();
        } while (!stopped && version !== requested);
        if (stopped) return false;
        accept(value);
        reread = false;
        return true;
      } catch (cause) {
        report(cause);
        return false;
      } finally {
        loading.value = false;
        reading = undefined;
      }
    })();
    return reading;
  }
  async function persist(): Promise<boolean> {
    if (stopped || saving.value || !pending.value) return false;
    saving.value = true;
    const command = pending.value;
    try {
      await client.save(clone(command));
      const value = await client.read();
      if (stopped) return false;
      pending.value = null;
      accept(value);
      return true;
    } catch (cause) {
      report(cause);
      return false;
    } finally {
      saving.value = false;
      if (reread && !pending.value && !stopped) void refresh();
    }
  }
  const canEdit = computed(
    () => !!snapshot.value && !pending.value && !saving.value && !loading.value
  );
  function save(settings: ChatPipelineSettings) {
    if (!canEdit.value) return Promise.resolve(false);
    draft.value = clone(settings);
    pending.value = {
      operationId: crypto.randomUUID(),
      expectedRevision: snapshot.value!.revision,
      settings: clone(settings),
    };
    return persist();
  }
  function setProcessorEnabled(id: string, enabled: boolean) {
    const processor = snapshot.value?.processors.find((p) => p.id === id);
    if (!processor || !draft.value || (processor.isCore && !enabled))
      return Promise.resolve(false);
    const ids = new Set(draft.value.enabledProcessorIds);
    if (enabled) ids.add(id);
    else ids.delete(id);
    return save({ ...draft.value, enabledProcessorIds: [...ids] });
  }
  function reorderProcessors(ids: string[]) {
    if (
      !draft.value ||
      ids.length !== snapshot.value?.processors.length ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !snapshot.value?.processors.some((p) => p.id === id))
    )
      return Promise.resolve(false);
    return save({ ...draft.value, orderedProcessorIds: [...ids] });
  }
  return {
    processors: computed(
      () =>
        draft.value?.orderedProcessorIds.map((id, index) => ({
          ...snapshot.value!.processors.find((p) => p.id === id)!,
          priority: (index + 1) * 100,
        })) ?? []
    ),
    enabledProcessorIds: computed(() => draft.value?.enabledProcessorIds ?? []),
    loading,
    saving,
    error,
    canEdit,
    hasPendingSave: computed(() => !!pending.value),
    refresh,
    retrySave: persist,
    setProcessorEnabled,
    reorderProcessors,
    resetToDefaults: () =>
      snapshot.value
        ? save(clone(snapshot.value.defaults))
        : Promise.resolve(false),
    stop: () => {
      stopped = true;
    },
  };
}
