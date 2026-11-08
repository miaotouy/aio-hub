// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, ref, shallowRef } from "vue";
import {
  defaultSkillConfig,
  type SkillManagerConfig,
  type SkillSettingsSnapshot,
  type SkillSettingsSave,
} from "@/shared/runtime/skill-settings";
interface Client {
  read(): Promise<SkillSettingsSnapshot>;
  save(command: SkillSettingsSave): Promise<{ revision: string }>;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
/** A versioned editable projection; failed/uncertain saves retain their original identity. */
export function createSkillSettingsState(
  client: Client,
  onError: (error: unknown) => void
) {
  const config = ref<SkillManagerConfig>(defaultSkillConfig());
  const snapshot = shallowRef<SkillSettingsSnapshot | null>(null);
  const pending = shallowRef<SkillSettingsSave | null>(null);
  const loading = ref(false),
    saving = ref(false),
    error = ref("");
  const dirty = computed(
    () => !!snapshot.value && !same(config.value, snapshot.value.config)
  );
  let stopped = false,
    requested = 0,
    reread = false,
    reading: Promise<boolean> | undefined;
  function report(cause: unknown) {
    if (stopped) return;
    error.value =
      cause instanceof Error ? cause.message : "技能配置暂时无法保存，请重试";
    onError(cause);
  }
  function refresh(discard = false): Promise<boolean> {
    if (stopped) return Promise.resolve(false);
    if (saving.value || (!discard && (pending.value || dirty.value))) {
      reread = true;
      return Promise.resolve(false);
    }
    requested++;
    if (reading) return reading;
    loading.value = true;
    reading = (async () => {
      try {
        let version: number, value: SkillSettingsSnapshot;
        do {
          version = requested;
          value = await client.read();
        } while (!stopped && requested !== version);
        if (stopped) return false;
        // Text inputs can change while the read is in flight. Keep their draft and base revision.
        if (!discard && (pending.value || dirty.value)) {
          reread = true;
          return false;
        }
        pending.value = null;
        snapshot.value = clone(value);
        config.value = clone(value.config);
        error.value = "";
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
    const command = pending.value;
    saving.value = true;
    requested++;
    try {
      const receipt = await client.save(clone(command));
      if (stopped) return false;
      snapshot.value = {
        config: clone(command.config),
        revision: receipt.revision,
      };
      pending.value = null;
      error.value = "";
      return true;
    } catch (cause) {
      report(cause);
      return false;
    } finally {
      saving.value = false;
      if (!pending.value && !stopped) {
        if (dirty.value) void save();
        else if (reread) void refresh();
      }
    }
  }
  function save(): Promise<boolean> {
    if (stopped || saving.value || loading.value) return Promise.resolve(false);
    if (pending.value) return persist();
    if (!snapshot.value) {
      report(new Error("请先加载技能配置后保存"));
      return Promise.resolve(false);
    }
    pending.value = {
      operationId: crypto.randomUUID(),
      expectedRevision: snapshot.value.revision,
      config: clone(config.value),
    };
    return persist();
  }
  return {
    config,
    loading,
    saving,
    error,
    dirty,
    hasPendingSave: computed(() => !!pending.value),
    ready: computed(() => !!snapshot.value),
    refresh,
    save,
    retry: persist,
    stop() {
      stopped = true;
    },
  };
}
