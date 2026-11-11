// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref } from "vue";
import { DEFAULT_WORKSPACE_CONFIG } from "../../../shared/recall/defaults";
import type { WorkspaceConfig } from "../../../shared/recall/types/recall-collection";
import type { RecallWorkspaceSnapshot } from "@/shared/runtime/recall-workspace";
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
/** An editor keeps the version it actually displayed, even while saved projections advance. */
export function createRecallWorkspaceDraft(
  saveConfig: (
    config: WorkspaceConfig,
    expectedRevision: string
  ) => Promise<RecallWorkspaceSnapshot & { acceptedRevision?: string }>
) {
  const config = ref<WorkspaceConfig>(
    structuredClone(DEFAULT_WORKSPACE_CONFIG)
  );
  const revision = ref(""),
    dirty = ref(false),
    saving = ref(false),
    error = ref("");
  function reset(snapshot: RecallWorkspaceSnapshot) {
    config.value = clone(snapshot.config);
    revision.value = snapshot.revision;
    dirty.value = false;
    error.value = "";
  }
  function observe(snapshot: RecallWorkspaceSnapshot) {
    if (!dirty.value && !saving.value) reset(snapshot);
  }
  function update(value: WorkspaceConfig) {
    config.value = clone(value);
    dirty.value = true;
  }
  async function save() {
    if (saving.value) return false;
    const input = clone(config.value),
      expected = revision.value;
    saving.value = true;
    error.value = "";
    try {
      const saved = await saveConfig(input, expected);
      if (JSON.stringify(config.value) === JSON.stringify(input)) reset(saved);
      else if (saved.revision === (saved.acceptedRevision ?? saved.revision)) {
        // Further local keystrokes build on this exact accepted save, not on remote edits.
        revision.value = saved.revision;
        dirty.value = true;
      } else {
        error.value =
          "思绪集设置已在其他窗口更新，当前编辑已保留，请重新加载后保存";
      }
      return true;
    } catch (cause) {
      error.value =
        cause instanceof Error ? cause.message : "思绪集设置保存失败，请重试";
      return false;
    } finally {
      saving.value = false;
    }
  }
  return {
    config,
    revision,
    dirty,
    saving,
    error,
    observe,
    update,
    save,
    reset,
  };
}
