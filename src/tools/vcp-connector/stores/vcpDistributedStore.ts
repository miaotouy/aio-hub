// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { defineStore } from "pinia";
import { ref, computed, watch } from "vue";
import { createModuleLogger } from "@/utils/logger";
import { defaultVcpDistributedConfig } from "@/shared/vcp/settings";
import { useVcpSettings } from "./vcpSettingsState";
import type {
  VcpDistributedConfig,
  VcpToolManifest,
  VcpBridgeManifest,
} from "../types/distributed";

const logger = createModuleLogger("vcp-connector/distributed-store");

export const useVcpDistributedStore = defineStore("vcp-distributed", () => {
  const settings = useVcpSettings("distributed", defaultVcpDistributedConfig);
  const { config } = settings;
  const savedConfig = computed(
    () => settings.savedConfig.value ?? defaultVcpDistributedConfig()
  );
  const initPromise = settings.initialize();
  watch(
    () =>
      JSON.stringify([
        savedConfig.value.enableBridge,
        savedConfig.value.disabledBridgeToolIds,
      ]),
    async (_next, before) => {
      if (!before || !settings.ready.value) return;
      try {
        const { vcpBridgeFactory } =
          await import("../services/VcpBridgeFactory");
        if (!savedConfig.value.enableBridge) await vcpBridgeFactory.teardown();
        else if (status.value === "connected") await vcpBridgeFactory.refresh();
      } catch (error) {
        logger.error("VCP 桥接设置应用失败", error);
      }
    }
  );

  const nodeId = ref<string | null>(null);
  const status = ref<"disconnected" | "connecting" | "connected" | "error">(
    "disconnected"
  );
  const exposedTools = ref<VcpToolManifest[]>([]);
  const pendingExposedTools = ref<VcpToolManifest[]>([]);
  const lastHeartbeat = ref<number | null>(null);

  // 桥接相关的状态
  const bridgeManifests = ref<VcpBridgeManifest[]>([]);
  const bridgeStatus = ref<"idle" | "fetching" | "ready" | "error">("idle");

  function setNodeId(id: string | null) {
    nodeId.value = id;
    logger.info(`Node ID set to: ${id}`);
  }

  function setStatus(newStatus: typeof status.value) {
    status.value = newStatus;
  }

  function updateHeartbeat() {
    lastHeartbeat.value = Date.now();
  }

  function setExposedTools(tools: VcpToolManifest[]) {
    exposedTools.value = tools;
  }

  function setPendingExposedTools(tools: VcpToolManifest[]) {
    pendingExposedTools.value = tools;
  }

  function confirmPendingExposedTools() {
    if (pendingExposedTools.value.length === 0) return false;
    exposedTools.value = [...pendingExposedTools.value];
    pendingExposedTools.value = [];
    return true;
  }

  function clearExposedTools() {
    exposedTools.value = [];
    pendingExposedTools.value = [];
  }

  function setBridgeManifests(manifests: VcpBridgeManifest[]) {
    bridgeManifests.value = manifests;
  }

  function setBridgeStatus(newStatus: typeof bridgeStatus.value) {
    bridgeStatus.value = newStatus;
  }

  function updateConfig(newConfig: Partial<VcpDistributedConfig>) {
    settings.update(newConfig);
  }

  /**
   * 注册工具到分布式暴露列表
   * 注意：这只是更新 Store 状态，实际协议发送由 composable/service 处理
   */
  function registerToolToVcp(toolId: string, methodName: string) {
    const fullId = `${toolId}:${methodName}`;
    if (!config.value.exposedToolIds.includes(fullId)) {
      updateConfig({
        exposedToolIds: [...config.value.exposedToolIds, fullId],
      });
    }
  }

  function unregisterToolFromVcp(toolId: string, methodName: string) {
    const fullId = `${toolId}:${methodName}`;
    updateConfig({
      exposedToolIds: config.value.exposedToolIds.filter((id) => id !== fullId),
    });
  }

  /**
   * 禁用/启用某个工具的分布式暴露
   */
  function toggleToolDisabled(fullId: string, disabled: boolean) {
    const current = new Set(config.value.disabledToolIds || []);
    if (disabled) {
      current.add(fullId);
    } else {
      current.delete(fullId);
    }
    updateConfig({ disabledToolIds: Array.from(current) });
  }

  /**
   * 禁用/启用某个桥接工具或命令的暴露
   */
  function toggleBridgeToolDisabled(id: string, disabled: boolean) {
    const current = new Set(config.value.disabledBridgeToolIds || []);
    if (disabled) {
      current.add(id);
    } else {
      current.delete(id);
    }
    updateConfig({ disabledBridgeToolIds: Array.from(current) });
  }

  return {
    config,
    savedConfig,
    settingsReady: settings.ready,
    settingsLoading: settings.loading,
    settingsSaving: settings.saving,
    settingsDirty: settings.dirty,
    settingsError: settings.error,
    hasPendingSave: settings.hasPendingSave,
    retrySettings: settings.flush,
    reloadSettings: settings.reload,
    flushSettings: settings.flush,
    nodeId,
    status,
    exposedTools,
    pendingExposedTools,
    lastHeartbeat,
    bridgeManifests,
    bridgeStatus,
    setNodeId,
    setStatus,
    updateHeartbeat,
    setExposedTools,
    setPendingExposedTools,
    confirmPendingExposedTools,
    clearExposedTools,
    setBridgeManifests,
    setBridgeStatus,
    initPromise,
    updateConfig,
    registerToolToVcp,
    unregisterToolFromVcp,
    toggleToolDisabled,
    toggleBridgeToolDisabled,
  };
});
