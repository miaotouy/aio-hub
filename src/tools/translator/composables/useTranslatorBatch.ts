// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useTranslatorStore } from "./useTranslatorStore";
import { useTranslatorCore } from "./useTranslatorCore";
import { useTranslationParameters } from "./useTranslatorEngine";
import {
  createFileQueue,
  type BatchRow,
  type TranslateFile,
} from "../core/fileQueue";
import { createFileTranslator } from "../core/fileTranslation";
import {
  pathKey,
  planOutputs,
  probeFile,
  readTranslationSource,
  saveTranslation,
} from "../services/batchFiles";
import type { TranslationChannel } from "../types";

export const useTranslatorBatch = defineStore("translator-files", () => {
  const store = useTranslatorStore();
  const { enabledProfiles } = useLlmProfiles();
  const { translateChannel } = useTranslatorCore();
  const errors = createModuleErrorHandler("tools/translator/batch");
  const rows = ref<BatchRow[]>([]);
  const directory = ref("");
  const presetId = ref(store.activePresetId);
  const channelId = ref("");
  const sourceLang = ref(store.sourceLang);
  const targetLang = ref(store.targetLang);
  const preparing = ref(false);
  const planningError = ref(false);
  const running = ref(false);
  const stopping = ref(false);
  const busy = computed(() => preparing.value || running.value);
  const session = shallowRef<{
    translate: TranslateFile;
    channel: TranslationChannel;
    presetName: string;
  }>();
  const locked = computed(() => !!session.value);
  const preset = computed(() =>
    store.presets.find((p) => p.id === presetId.value)
  );
  const channels = computed(() => preset.value?.channels ?? []);
  watch(
    () => channels.value.map((ch) => ch.id),
    (ids) => {
      if (!locked.value && !ids.includes(channelId.value))
        channelId.value = ids.length === 1 ? ids[0] : "";
    },
    { immediate: true }
  );
  const channel = computed(
    () =>
      session.value?.channel ??
      channels.value.find((item) => item.id === channelId.value)
  );
  const available = computed(() => {
    const selected = channel.value;
    return (
      !!selected &&
      enabledProfiles.value.some(
        (profile) =>
          profile.id === selected.profileId &&
          profile.models.some((model) => model.id === selected.modelId)
      )
    );
  });
  const waiting = computed(() =>
    rows.value.filter(
      (row) => row.status === "waiting" || row.status === "stopped"
    )
  );
  const failed = computed(() =>
    rows.value.filter((row) => row.status === "failed")
  );
  const pending = computed(() =>
    rows.value.filter((row) => row.status === "pendingSave")
  );
  const saved = computed(
    () => rows.value.filter((row) => row.status === "saved").length
  );
  const queue = createFileQueue({
    read: readTranslationSource,
    save: (row, content) => saveTranslation(row, content, rows.value),
  });
  let controller: AbortController | undefined;

  async function prepare(operation: () => Promise<void>) {
    if (busy.value) return;
    preparing.value = true;
    try {
      await operation();
      await planOutputs(rows.value, directory.value);
      planningError.value = false;
    } catch (error) {
      planningError.value = true;
      errors.error(error, "无法预览输出路径，请检查文件和目录后重试");
    } finally {
      preparing.value = false;
    }
  }
  async function add(paths: string[]) {
    if (locked.value) return;
    await prepare(async () => {
      const known = new Set(rows.value.map((row) => pathKey(row.path)));
      const fresh = [
        ...new Map(paths.map((path) => [pathKey(path), path])).entries(),
      ].filter(([key]) => !known.has(key));
      if (rows.value.length + fresh.length > 50) {
        customMessage.warning(
          `每批最多 50 份，还可添加 ${50 - rows.value.length} 份`
        );
        return;
      }
      const files = await Promise.all(fresh.map(([, path]) => probeFile(path)));
      for (const row of files) {
        const key = pathKey(row.path);
        if (!known.has(key)) rows.value.push(row);
        known.add(key);
      }
    });
  }
  async function recheck(row: BatchRow) {
    await prepare(async () => {
      Object.assign(row, await probeFile(row.path));
    });
  }
  async function setDirectory(path: string) {
    await prepare(async () => {
      directory.value = path;
    });
  }
  function remove(row: BatchRow) {
    if (busy.value) return;
    queue.discard(row.id);
    rows.value = rows.value.filter((item) => item.id !== row.id);
    if (!rows.value.length) reset();
    else if (!locked.value) void setDirectory(directory.value);
  }
  function reset() {
    if (busy.value) return;
    for (const row of rows.value) queue.discard(row.id);
    rows.value = [];
    session.value = undefined;
    planningError.value = false;
    if (!preset.value) presetId.value = store.activePresetId;
    if (!channel.value)
      channelId.value = channels.value.length === 1 ? channels.value[0].id : "";
  }
  function startSession() {
    if (!channel.value || !preset.value) return;
    const selected = { ...channel.value };
    const settings = shallowRef({ ...store.settings });
    const params = useTranslationParameters({ settings, enabledProfiles });
    const translate = createFileTranslator({
      channel: selected,
      sourceLang: sourceLang.value,
      targetLang: targetLang.value,
      basePrompt: preset.value.prompt,
      chunkSize: settings.value.splitChunkSize,
      temperature: selected.temperature ?? settings.value.defaultTemperature,
      thinking: params.resolveChannelThinkingParams(selected),
      getMaxTokens: (text) => params.getEffectiveMaxTokens(text, selected),
      translateChannel,
    });
    session.value = {
      translate,
      channel: selected,
      presetName: preset.value.name,
    };
  }
  async function run(retry = false) {
    const targets = retry ? failed.value : waiting.value;
    if (
      busy.value ||
      pending.value.length ||
      !available.value ||
      planningError.value ||
      !targets.length
    )
      return;
    if (!session.value) startSession();
    if (!session.value) return;
    controller = new AbortController();
    running.value = true;
    try {
      await queue.run(targets, session.value.translate, controller.signal);
    } finally {
      controller = undefined;
      running.value = false;
      stopping.value = false;
    }
  }
  function stop() {
    if (controller) {
      stopping.value = true;
      controller.abort();
    }
  }
  async function resave(row: BatchRow) {
    if (busy.value || planningError.value) return;
    preparing.value = true;
    try {
      await queue.resave(row);
    } finally {
      preparing.value = false;
    }
  }
  return {
    rows,
    directory,
    presetId,
    channelId,
    sourceLang,
    targetLang,
    channels,
    channel,
    available,
    locked,
    busy,
    running,
    stopping,
    planningError,
    waiting,
    failed,
    pending,
    saved,
    sessionName: computed(() => session.value?.presetName),
    add,
    recheck,
    setDirectory,
    remove,
    reset,
    run,
    stop,
    resave,
  };
});
