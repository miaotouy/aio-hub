// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, ref, shallowRef, type Ref } from "vue";
interface Snapshot<T> {
  config: T;
  revision: string;
}
interface Save<T> {
  operationId: string;
  expectedRevision: string;
  config: T;
}
interface Client<T> {
  read(): Promise<Snapshot<T>>;
  save(command: Save<T>): Promise<{ revision: string }>;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
/** A versioned editable projection; failed/uncertain saves retain their original identity. */
export function createVersionedSettingsState<T>(
  defaults: () => T,
  client: Client<T>,
  onError: (error: unknown) => void,
  label: string,
  hasLocalDraft: () => boolean = () => false
) {
  const config = ref(defaults()) as Ref<T>;
  const snapshot = shallowRef<Snapshot<T> | null>(null);
  let inFlight: Promise<boolean> | undefined;
  const pending = shallowRef<Save<T> | null>(null);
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
      cause instanceof Error ? cause.message : `${label}暂时无法保存，请重试`;
    onError(cause);
  }
  function refresh(discard = false): Promise<boolean> {
    if (stopped) return Promise.resolve(false);
    if (
      saving.value ||
      (!discard && (pending.value || dirty.value || hasLocalDraft()))
    ) {
      reread = true;
      return Promise.resolve(false);
    }
    requested++;
    if (reading) return reading;
    loading.value = true;
    reading = (async () => {
      try {
        let version: number, value: Snapshot<T>;
        do {
          version = requested;
          value = await client.read();
        } while (!stopped && requested !== version);
        if (stopped) return false;
        // Text inputs can change while the read is in flight. Keep their draft and base revision.
        if (!discard && (pending.value || dirty.value || hasLocalDraft())) {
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
  function persist(): Promise<boolean> {
    if (saving.value) return inFlight ?? Promise.resolve(false);
    inFlight = performSave();
    return inFlight;
  }
  async function performSave(): Promise<boolean> {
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
      report(new Error(`请先加载${label}后保存`));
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
    savedConfig: computed(() => snapshot.value?.config),
    async flush(): Promise<boolean> {
      if (loading.value || !snapshot.value || stopped) return false;
      while (saving.value || pending.value || dirty.value) {
        if (!(await (saving.value ? inFlight! : save()))) return false;
      }
      return true;
    },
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
