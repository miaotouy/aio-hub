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

/**
 * useInspectorManager — LLM Inspector 顶层 facade
 *
 * 这是 inspector 工具页面唯一的入口 composable。它本身**不**负责具体业务，
 * 而是把以下三个子模块聚合在一起，并连接它们之间为数不多的耦合点：
 *
 * 1. [`useInspectorConfig`](src/tools/llm-inspector/composables/useInspectorConfig.ts:1)
 *    持久化层：config / layout / 历史 / API Key 脱敏复制。
 * 2. [`useExternalProxy`](src/tools/llm-inspector/composables/useExternalProxy.ts:1)
 *    外部代理生命周期：proxyService 启停 + 事件桥接。
 * 3. [`useInternalMonitor`](src/tools/llm-inspector/composables/useInternalMonitor.ts:1)
 *    后台记录：增量读取共享记录，更新窗口中的列表与流式展示。
 *
 * 此外本 facade 集中处理：
 * - 状态机 `state: InspectorState`（总开关 / 内部 / 外部 / proxyStatus）
 * - 状态机联动：监听 `isGlobalEnabled & monitorInternal` 联动后台采集开关
 * - 总开关关闭时强制停外部代理
 * - 自动保存 watch（config / 过滤项变化时调 saveConfig）
 * - 启动时序：loadConfig → checkInspectorStatus
 * - 对外 API（兼容旧调用方）
 */

import { reactive, computed, watch, onMounted, onUnmounted } from "vue";
import { storeToRefs } from "pinia";

import { createModuleErrorHandler } from "@utils/errorHandler";
import { useInspectorRecordsStore } from "../stores/inspectorRecordsStore";
import { useInspectorStreamStore } from "../stores/inspectorStreamStore";

import { useInspectorConfig } from "./useInspectorConfig";
import { useExternalProxy } from "./useExternalProxy";
import { useInternalMonitor } from "./useInternalMonitor";
import { type InspectorState, type ProxyStatus } from "../types/hooks";

const errorHandler = createModuleErrorHandler("LlmInspector/InspectorManager");

/**
 * LLM 检查器顶层管理器。整个 inspector 页面唯一的入口 composable。
 */
export function useInspectorManager() {
  // === 状态机（C3）===
  // 集中管理总开关 / 内部监控 / 外部代理 三层状态：
  // - isGlobalEnabled: 总开关，关闭后不再启用任何子监控
  // - monitorInternal: 是否启用后台内置采集
  // - monitorExternal: 是否启用外部 HTTP 代理（由 useExternalProxy 写入）
  // - externalProxyStatus: 外部代理状态机（stopped / starting / running / stopping / error）
  const state = reactive<InspectorState>({
    isGlobalEnabled: true,
    monitorInternal: false,
    monitorExternal: false,
    externalProxyStatus: "stopped" as ProxyStatus,
  });

  // === 共享底层管理器 ===
  const recordsStore = useInspectorRecordsStore();
  const { records, selectedRecord } = storeToRefs(recordsStore);
  const streamStore = useInspectorStreamStore();
  const { isStreamingActive, activeStreamCount } = storeToRefs(streamStore);

  // === 子 composable：配置层 ===
  const configMgr = useInspectorConfig({
    getFilterOptions: () => recordsStore.getFilterOptions(),
  });

  // === 子 composable：外部代理层 ===
  const proxyMgr = useExternalProxy({
    config: configMgr.config,
    state,
    onTargetUrlChange: (url) => configMgr.addUrlToHistory(url),
  });

  const internalMonitor = useInternalMonitor(state, configMgr.maxRecords);

  // === 兼容性别名 / 计算属性 ===
  const isRunning = proxyMgr.isRunning;

  const inspectorStatus = computed(() => ({
    isRunning: isRunning.value,
    port: configMgr.config.value.port,
    targetUrl: proxyMgr.currentTargetUrl.value,
    recordCount: records.value.length,
    activeStreams: activeStreamCount.value,
  }));

  // === 清理 / 复合操作 ===
  async function clearRecords() {
    await internalMonitor.clear();
    recordsStore.clearAllRecords();
    streamStore.clearAllStreamBuffers();
  }

  // === 自动保存：配置 / UI 偏好变化 ===
  watch(
    [
      configMgr.config,
      configMgr.maskApiKeys,
      configMgr.targetUrlHistory,
      configMgr.layout,
      configMgr.autoEstimateTokens,
      configMgr.maxRecords,
    ],
    () => {
      configMgr.saveConfig().catch((err) =>
        errorHandler.handle(err, {
          userMessage: "自动保存配置失败",
          showToUser: false,
        })
      );
    },
    { deep: true }
  );

  // === 自动保存：过滤选项变化 ===
  watch(
    () => recordsStore.filterOptions,
    () => {
      configMgr.saveConfig().catch((err) =>
        errorHandler.handle(err, {
          userMessage: "自动保存过滤选项失败",
          showToUser: false,
        })
      );
    },
    { deep: true }
  );

  // === 同步 maxRecords 配置到 records store（双向：加载后立即同步、修改后实时同步）===
  watch(
    () => configMgr.maxRecords.value,
    (value) => {
      recordsStore.setMaxRecords(value);
    },
    { immediate: true }
  );

  // === 状态机联动：总开关关闭时停外部代理 ===
  // 总开关关闭时同步停止后台内置采集和外部代理。
  // 外部代理仍占用端口转发流量，随总开关一并停止。

  watch(
    () => state.isGlobalEnabled,
    (enabled) => {
      if (!enabled && state.externalProxyStatus === "running") {
        proxyMgr.stopInspector().catch((err) =>
          errorHandler.handle(err, {
            userMessage: "关闭总开关时停止外部代理失败",
            showToUser: false,
          })
        );
      }
    }
  );

  onMounted(async () => {
    await configMgr.loadConfig();
    await proxyMgr.checkInspectorStatus();
  });
  onUnmounted(() => streamStore.clearAllStreamBuffers());

  async function deleteRecord(id: string) {
    if (recordsStore.findRecordById(id)?.source === "internal")
      await internalMonitor.delete(id);
    else recordsStore.deleteRecord(id);
    streamStore.clearStreamBuffer(id);
  }
  // === 对外 API（保持向后兼容） ===
  return {
    // 状态机
    state,

    // 状态（兼容字段）
    isRunning,
    currentTargetUrl: proxyMgr.currentTargetUrl,
    config: configMgr.config,
    maskApiKeys: configMgr.maskApiKeys,
    isLoading: proxyMgr.isLoading,
    error: proxyMgr.error,
    targetUrlHistory: configMgr.targetUrlHistory,
    layout: configMgr.layout,
    autoEstimateTokens: configMgr.autoEstimateTokens,
    maxRecords: configMgr.maxRecords,

    // 计算属性
    inspectorStatus,
    canStartInspector: proxyMgr.canStart,
    canStopInspector: proxyMgr.canStop,

    // 记录管理器
    records,
    selectedRecord,
    filterOptions: recordsStore.filterOptions,
    filteredRecords: computed(() => recordsStore.getFilteredRecords()),

    // 流式处理器
    isStreamingActive,
    activeStreamCount,

    // 方法 — 代理
    startInspector: proxyMgr.startInspector,
    stopInspector: proxyMgr.stopInspector,
    updateTargetUrl: proxyMgr.updateTargetUrl,
    checkInspectorStatus: proxyMgr.checkInspectorStatus,

    // 方法 — 配置
    loadConfig: configMgr.loadConfig,
    saveConfig: configMgr.saveConfig,
    copyWithMask: configMgr.copyWithMask,
    clearRecords,

    // 记录管理方法
    selectRecord: recordsStore.selectRecord,
    deleteRecord,
    updateFilterOptions: recordsStore.updateFilterOptions,
    getRecordStats: recordsStore.getRecordStats,

    // 流式处理方法
    getDisplayResponseBody: streamStore.getDisplayResponseBody,
    extractContent: streamStore.extractContent,
    canShowTextMode: streamStore.canShowTextMode,

    // 工具方法
    clearError: proxyMgr.clearError,
  };
}
