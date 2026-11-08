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

import { ref, computed, onScopeDispose } from "vue";
import { open as openDialog } from "@/platform/native/dialog";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
import { useVcpDistributedStore } from "@/tools/vcp-connector/stores/vcpDistributedStore";
import * as actions from "../actions";
import { DEFAULT_CONFIG } from "../config";
import { fileOperatorSettingsClient } from "@/services/file-operator-settings-client";
import type {
  FileOperatorAuditSnapshot,
  FileOperatorSettingsSnapshot,
} from "@/shared/file-operator/settings";
import type { AioFileOperatorConfig, OperationLogEntry } from "../types";

const errorHandler = createModuleErrorHandler("AioFileOperator/UI");

const FILE_OPERATOR_TOOL_ID = "aio-file-operator";

export function useFileOperator() {
  const distStore = useVcpDistributedStore();

  // 状态变量
  const config = ref<AioFileOperatorConfig>({
    ...DEFAULT_CONFIG,
    allowedDirectories: [...DEFAULT_CONFIG.allowedDirectories],
    blackListRules: [...DEFAULT_CONFIG.blackListRules],
  });

  const workingDirectory = ref<string | null>(null);
  const maxFileSizeMB = ref(10);
  const logs = ref<OperationLogEntry[]>([]);
  let settings: FileOperatorSettingsSnapshot | undefined;
  let audit: FileOperatorAuditSnapshot | undefined;
  const auditError = ref("");
  const settingsError = ref("");
  const loadingSettings = ref(false);
  let legacyLogs: OperationLogEntry[] = [];
  const updateLogs = () => {
    logs.value = [...legacyLogs, ...(audit?.entries ?? [])]
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(-100);
  };
  onScopeDispose(
    actions.subscribeOperationLogs((entries) => {
      legacyLogs = entries;
      updateLogs();
    })
  );
  const newDirectoryPath = ref("");
  const newRulePath = ref("");
  const newRuleType = ref<"block" | "approve">("block");

  const isFileOperatorSyncedToVcp = computed(() => {
    return distStore.exposedTools.some(
      (tool) => tool.name === FILE_OPERATOR_TOOL_ID
    );
  });

  const isFileOperatorPendingSync = computed(() => {
    return distStore.pendingExposedTools.some(
      (tool) => tool.name === FILE_OPERATOR_TOOL_ID
    );
  });

  // 真实核对分布式桥接状态：连接通道打开且 VCP 已确认当前工具清单。
  const isDistributedExposed = computed(() => {
    return distStore.status === "connected" && isFileOperatorSyncedToVcp.value;
  });

  const distributedStatusText = computed(() => {
    switch (distStore.status) {
      case "connecting":
        return "分布式连接中";
      case "connected":
        if (isFileOperatorSyncedToVcp.value) return "分布式已桥接";
        if (isFileOperatorPendingSync.value) return "分布式同步中";
        if (!distStore.nodeId) return "等待节点确认";
        return "分布式未暴露";
      case "error":
        return "分布式异常";
      default:
        return "本地就绪";
    }
  });

  // 排序后的日志（最新的在最上面）
  const sortedLogs = computed(() => {
    return [...logs.value].reverse().sort((a, b) => b.timestamp - a.timestamp);
  });

  // 加载配置
  async function loadConfig() {
    loadingSettings.value = true;
    try {
      await saveQueue;
      settings = await fileOperatorSettingsClient.read();
      config.value = settings.config;
      workingDirectory.value = settings.workspace;
      await refreshLogs();
      maxFileSizeMB.value = Math.round(config.value.maxFileSize / 1024 / 1024);
      settingsError.value = "";
    } catch (error) {
      settingsError.value =
        error instanceof Error ? error.message : "加载文件安全配置失败，请重试";
      errorHandler.handle(error as Error, { userMessage: settingsError.value });
    } finally {
      loadingSettings.value = false;
    }
  }

  let saveQueue: Promise<boolean> = Promise.resolve(true);

  // 保存配置
  function saveConfig(): Promise<boolean> {
    const draft: AioFileOperatorConfig = JSON.parse(
      JSON.stringify(config.value)
    );
    const save = saveQueue.then(async () => {
      try {
        if (!settings) throw Error("请先加载文件安全配置后保存");
        const receipt = await fileOperatorSettingsClient.save({
          operationId: crypto.randomUUID(),
          expectedRevision: settings.revision,
          config: draft,
        });
        settings = { ...settings, config: draft, revision: receipt.revision };
        settingsError.value = "";
        await refreshLogs();
        return true;
      } catch (error) {
        settingsError.value =
          error instanceof Error
            ? error.message
            : "保存安全配置失败，请保留编辑并重新加载配置";
        errorHandler.handle(error as Error, {
          userMessage: settingsError.value,
        });
        return false;
      }
    });
    saveQueue = save;
    return save;
  }

  // 更新最大文件大小
  function updateMaxFileSize(val: any) {
    config.value.maxFileSize = val * 1024 * 1024;
    saveConfig();
  }

  // 处理路径拖放
  const handlePathDrop = (paths: string[]) => {
    if (paths.length > 0) {
      newDirectoryPath.value = paths[0];
      customMessage.success(`已选择路径: ${paths[0]}`);
    }
  };

  // 选择目录
  async function selectDirectory() {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: "选择允许 AI 访问的白名单目录",
      });

      if (typeof selected === "string") {
        newDirectoryPath.value = selected;
      }
    } catch (e) {
      console.error("选择目录失败", e);
    }
  }

  // 添加自定义目录
  async function addNewDirectory() {
    const path = newDirectoryPath.value.trim();
    if (!path) return;

    // 校验是否是绝对路径
    const isAbsolute = /^(?:[a-zA-Z]:[\\/]|[\\/]).+$/.test(path);
    if (!isAbsolute) {
      customMessage.error("请输入有效的绝对路径");
      return;
    }

    const normalized = path.replace(/\\/g, "/");
    if (config.value.allowedDirectories.includes(normalized)) {
      customMessage.warning("该目录已在列表中");
      return;
    }

    config.value.allowedDirectories.push(normalized);
    if (await saveConfig()) {
      newDirectoryPath.value = "";
      customMessage.success("成功添加允许目录");
    }
  }

  // 删除目录
  function removeDirectory(index: number) {
    if (config.value.sandboxMode === "blacklist") return;
    if (config.value.allowedDirectories[index] === workingDirectory.value)
      return;
    config.value.allowedDirectories.splice(index, 1);
    saveConfig();
  }

  // 重置为默认
  async function resetToDefault() {
    if (config.value.sandboxMode === "blacklist") return;
    config.value.allowedDirectories =
      await fileOperatorSettingsClient.defaultDirectories();
    await saveConfig();
  }

  // 选择规则路径
  async function selectRulePath() {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: "选择规则目录",
      });

      if (typeof selected === "string") {
        newRulePath.value = selected;
      }
    } catch (e) {
      console.error("选择目录失败", e);
    }
  }

  // 处理规则路径拖放
  const handleRulePathDrop = (paths: string[]) => {
    if (paths.length > 0) {
      newRulePath.value = paths[0];
      customMessage.success(`已选择路径: ${paths[0]}`);
    }
  };

  // 添加安全规则
  async function addNewRule() {
    const path = newRulePath.value.trim();
    if (!path) return;

    // 校验是否是绝对路径
    const isAbsolute = /^(?:[a-zA-Z]:[\\/]|[\\/]).+$/.test(path);
    if (!isAbsolute) {
      customMessage.error("请输入有效的绝对路径");
      return;
    }

    const normalized = path.replace(/\\/g, "/");

    if (!config.value.blackListRules) {
      config.value.blackListRules = [];
    }

    if (config.value.blackListRules.some((r) => r.path === normalized)) {
      customMessage.warning("该路径已在规则列表中");
      return;
    }

    config.value.blackListRules.push({
      id: Math.random().toString(36).substring(2, 9),
      path: normalized,
      type: newRuleType.value,
    });

    if (await saveConfig()) {
      newRulePath.value = "";
      customMessage.success("成功添加安全规则");
    }
  }

  // 删除安全规则
  async function removeRule(index: number) {
    config.value.blackListRules.splice(index, 1);
    if (await saveConfig()) customMessage.success("成功删除安全规则");
  }

  // 刷新日志
  async function refreshLogs() {
    try {
      const [previousLogs, snapshot] = await Promise.all([
        actions.getOperationLogs(),
        fileOperatorSettingsClient.readAudit(),
      ]);
      legacyLogs = previousLogs;
      // Audit observations never change the configuration version associated with an edited draft.
      audit = snapshot;
      updateLogs();
      auditError.value = "";
    } catch (error) {
      auditError.value =
        error instanceof Error ? error.message : "加载文件日志失败，请刷新重试";
      errorHandler.handle(error as Error, { showToUser: false });
    }
  }
  let disposed = false;
  let pollTimer: ReturnType<typeof setTimeout>;
  const poll = async () => {
    try {
      await refreshLogs();
    } catch (error) {
      errorHandler.handle(error as Error, { showToUser: false });
    } finally {
      if (!disposed) pollTimer = setTimeout(poll, 5000);
    }
  };
  pollTimer = setTimeout(poll, 5000);
  onScopeDispose(() => {
    disposed = true;
    clearTimeout(pollTimer);
  });

  // 清空日志
  async function clearLogs() {
    try {
      const snapshot = audit ?? (await fileOperatorSettingsClient.readAudit());
      await fileOperatorSettingsClient.clearAudit({
        operationId: crypto.randomUUID(),
        expectedAuditRevision: snapshot.revision,
      });
      await actions.clearLogs();
      await refreshLogs();
    } catch (error) {
      auditError.value =
        error instanceof Error
          ? error.message
          : "清空文件日志失败，请刷新后重试";
      errorHandler.handle(error as Error, { userMessage: auditError.value });
    }
  }

  return {
    config,
    settingsError,
    auditError,
    loadingSettings,
    workingDirectory,
    maxFileSizeMB,
    logs,
    newDirectoryPath,
    newRulePath,
    newRuleType,
    isDistributedExposed,
    distributedStatusText,
    sortedLogs,
    loadConfig,
    saveConfig,
    updateMaxFileSize,
    handlePathDrop,
    selectDirectory,
    addNewDirectory,
    removeDirectory,
    resetToDefault,
    selectRulePath,
    handleRulePathDrop,
    addNewRule,
    removeRule,
    refreshLogs,
    clearLogs,
  };
}
