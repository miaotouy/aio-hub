// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { inject } from "vue";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
export function useAgentToolConfig() {
  const editForm = inject<any>("agent-edit-form");
  const ensureConfig = () => {
    if (!editForm) return;
    if (!editForm.toolCallConfig) {
      editForm.toolCallConfig = JSON.parse(
        JSON.stringify(DEFAULT_TOOL_CALL_CONFIG)
      );
    }
    if (!editForm.toolCallConfig.toolToggles) {
      editForm.toolCallConfig.toolToggles = {};
    }
    if (!editForm.toolCallConfig.autoApproveTools) {
      editForm.toolCallConfig.autoApproveTools = {};
    }
    if (!editForm.toolCallConfig.toolSettings) {
      editForm.toolCallConfig.toolSettings = {};
    }
    if (!editForm.toolCallConfig.methodToggles) {
      editForm.toolCallConfig.methodToggles = {};
    }
    if (!editForm.toolCallConfig.autoApproveMethods) {
      editForm.toolCallConfig.autoApproveMethods = {};
    }
    if (editForm.toolCallConfig.autoInjectIfMacroMissing === undefined) {
      editForm.toolCallConfig.autoInjectIfMacroMissing = false;
    }
    if (!editForm.toolCallConfig.overrides) {
      editForm.toolCallConfig.overrides = {};
    }
    if (editForm.toolCallConfig.rateLimitEnabled === undefined) {
      editForm.toolCallConfig.rateLimitEnabled = false;
    }
    if (editForm.toolCallConfig.rateLimitInterval === undefined) {
      editForm.toolCallConfig.rateLimitInterval = 0;
    }
  };

  ensureConfig();
  return { editForm, ensureConfig };
}
