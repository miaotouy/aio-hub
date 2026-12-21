// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, reactive, watch, onScopeDispose } from "vue";
import { listen } from "@/platform/native/events";
import { backendPluginClient } from "@/services/backend-plugin-client";
import type {
  PluginSettingsSave,
  PluginSettingsSnapshot,
} from "@/shared/runtime/plugins";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const errors = createModuleErrorHandler("plugins/settings-editor");
interface Editor {
  id: string;
  snapshot: PluginSettingsSnapshot | null;
  draft: Record<string, unknown>;
  loading: boolean;
  saving: boolean;
  dirty: boolean;
  updated: boolean;
  error: string;
  pending: PluginSettingsSave | null;
  request: number;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
/** Drafts and unresolved commands stay attached to the selected plugin identity. */
export function usePluginSettingsEditor(selectedId: () => string | undefined) {
  const editors = reactive(new Map<string, Editor>());
  let stopped = false,
    unlisten: (() => void) | undefined;
  const state = computed(() => {
    const id = selectedId();
    return id ? editors.get(id) : undefined;
  });
  function report(editor: Editor, cause: unknown) {
    if (stopped) return;
    if (
      cause instanceof Error &&
      "code" in cause &&
      cause.code === "PLUGIN_SETTINGS_UPDATE_REQUIRED"
    ) {
      editor.snapshot = null;
      editor.pending = null;
    }
    editor.error =
      cause instanceof Error ? cause.message : "插件配置暂时无法更新，请重试";
    errors.handle(cause, { showToUser: false });
  }
  function accept(editor: Editor, value: PluginSettingsSnapshot) {
    editor.snapshot = value;
    editor.draft = clone(value.publicValues);
    editor.pending = null;
    editor.error = "";
    editor.dirty = false;
    editor.updated = false;
  }
  async function read(editor: Editor, discard = false) {
    if (stopped || editor.saving) return false;
    if (!discard && (editor.dirty || editor.pending)) {
      editor.updated = true;
      return false;
    }
    const request = ++editor.request;
    editor.loading = true;
    try {
      const value = await backendPluginClient.readSettings(editor.id);
      if (
        stopped ||
        request !== editor.request ||
        editor.saving ||
        (!discard && (editor.dirty || editor.pending))
      )
        return false;
      accept(editor, value);
      return true;
    } catch (cause) {
      if (request === editor.request) report(editor, cause);
      return false;
    } finally {
      if (!stopped && request === editor.request) editor.loading = false;
    }
  }
  const observation = listen("plugins://changed", () => {
    const editor = state.value;
    if (!editor || stopped) return;
    editor.updated = true;
    if (!editor.saving) void read(editor);
  })
    .then((stop) => {
      if (stopped) stop();
      else unlisten = stop;
    })
    .catch((cause) => {
      if (state.value) report(state.value, cause);
    });
  watch(
    selectedId,
    (id) => {
      if (!id || stopped) return;
      let editor = editors.get(id);
      if (!editor) {
        editors.set(id, {
          id,
          snapshot: null,
          draft: {},
          loading: false,
          saving: false,
          dirty: false,
          updated: false,
          error: "",
          pending: null,
          request: 0,
        });
        editor = editors.get(id)!;
      }
      if (!editor.snapshot || (!editor.dirty && !editor.pending))
        void observation.then(() => read(editor));
    },
    { immediate: true }
  );
  async function save() {
    const editor = state.value;
    if (
      !editor ||
      !editor.snapshot ||
      editor.loading ||
      editor.saving ||
      stopped
    )
      return false;
    editor.pending ??= {
      id: editor.id,
      operationId: crypto.randomUUID(),
      expectedRevision: editor.snapshot.revision,
      schemaRevision: editor.snapshot.schemaRevision,
      values: clone(editor.draft),
    };
    const command = clone(editor.pending);
    editor.saving = true;
    editor.request++;
    try {
      const value = await backendPluginClient.saveSettings(command);
      if (stopped) return false;
      const updated = editor.updated;
      accept(editor, value);
      editor.updated = updated;
      return true;
    } catch (cause) {
      report(editor, cause);
      return false;
    } finally {
      editor.saving = false;
      if (!stopped && editor.updated && !editor.pending) void read(editor);
    }
  }
  function update(value: Record<string, unknown>) {
    const e = state.value;
    if (!e?.snapshot || e.saving || e.loading || e.pending) return;
    e.draft = clone(value);
    e.dirty = true;
  }
  function touch() {
    const e = state.value;
    if (e?.snapshot && !e.loading && !e.saving && !e.pending) e.dirty = true;
  }
  onScopeDispose(() => {
    stopped = true;
    unlisten?.();
  });
  return {
    state,
    save,
    update,
    touch,
    reload: () =>
      state.value ? read(state.value, true) : Promise.resolve(false),
  };
}
