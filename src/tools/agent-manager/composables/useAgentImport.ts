// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent, ref, shallowRef } from "vue";
import { useAgentStore } from "../stores/agentStore";
import type {
  AgentImportPreflightResult,
  ConfirmImportParams,
} from "../types/agentImportExport";

export const ImportAgentDialog = defineAsyncComponent(
  () => import("../components/management/ImportAgentDialog.vue")
);

/** 每个窗口独立持有预检结果，关闭时释放本批资源。 */
export function useAgentImport() {
  const agentStore = useAgentStore();
  const importLoading = ref(false);
  const importPreflightResult = shallowRef<AgentImportPreflightResult | null>(
    null
  );

  async function importFiles(files: File[]) {
    if (!files.length || importLoading.value || importPreflightResult.value)
      return;
    importLoading.value = true;
    try {
      importPreflightResult.value =
        await agentStore.preflightImportAgents(files);
    } catch {
      // 预检服务负责显示错误。
    } finally {
      importLoading.value = false;
    }
  }

  function closeImport() {
    importPreflightResult.value = null;
  }

  function confirmImport(
    resolvedAgents: ConfirmImportParams["resolvedAgents"],
    worldbookOptions: Pick<
      ConfirmImportParams,
      "bundledWorldbooks" | "embeddedWorldbooks"
    >
  ) {
    if (!importPreflightResult.value) return;
    void agentStore.confirmImportAgents({
      resolvedAgents,
      assets: importPreflightResult.value.assets,
      ...worldbookOptions,
    });
    closeImport();
  }

  return {
    importLoading,
    importPreflightResult,
    importFiles,
    closeImport,
    confirmImport,
  };
}
