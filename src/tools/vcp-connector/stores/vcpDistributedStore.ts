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
import { computed } from "vue";
import { useVcpRuntimeStore } from "./vcpRuntimeStore";
import { defaultVcpDistributedConfig } from "@/shared/vcp/settings";
import { useVcpSettings } from "./vcpSettingsState";
import type { VcpDistributedConfig } from "../types/distributed";

export const useVcpDistributedStore = defineStore("vcp-distributed", () => {
  const settings = useVcpSettings("distributed", defaultVcpDistributedConfig);
  const { config } = settings;
  const savedConfig = computed(
    () => settings.savedConfig.value ?? defaultVcpDistributedConfig()
  );
  const initPromise = settings.initialize();
  const runtime = useVcpRuntimeStore();
  const nodeId = computed(() => runtime.snapshot?.distributed.nodeId ?? null);
  const status = computed(
    () => runtime.snapshot?.distributed.status ?? "disconnected"
  );
  const exposedTools = computed(
    () => runtime.snapshot?.distributed.exposedTools ?? []
  );
  const pendingExposedTools = computed(
    () => runtime.snapshot?.distributed.pendingExposedTools ?? []
  );
  const lastHeartbeat = computed(
    () => runtime.snapshot?.distributed.lastHeartbeat ?? null
  );
  const bridgeManifests = computed(
    () => runtime.snapshot?.distributed.bridgeManifests ?? []
  );
  const bridgeStatus = computed(
    () => runtime.snapshot?.distributed.bridgeStatus ?? "idle"
  );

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
    initPromise,
    updateConfig,
    registerToolToVcp,
    unregisterToolFromVcp,
    toggleToolDisabled,
    toggleBridgeToolDisabled,
  };
});
