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
import { ref, computed, shallowRef, watch } from "vue";
import { createModuleLogger } from "@/utils/logger";
import { useStartupStore } from "@/stores/startupStore";
import {
  VcpMessage,
  VcpMessageType,
  ConnectionState,
  FilterState,
  MessageStats,
  VcpConfig,
  RagRetrievalMessage,
  ThinkingChainMessage,
  AgentChatPreviewMessage,
  AiMemoRetrievalMessage,
  PluginStepStatusMessage,
  VcpLogMessage,
  VcpNotificationMode,
} from "../types/protocol";
import { useDetachedManager } from "@/composables/useDetachedManager";
import { useNotification } from "@/composables/useNotification";
import { customMessage } from "@/utils/customMessage";
import { tryParseStructuredContent } from "../utils/contentFormatter";
import { defaultVcpConfig } from "@/shared/vcp/settings";
import { useVcpSettings } from "./vcpSettingsState";
import { useVcpRuntimeStore } from "./vcpRuntimeStore";
const logger = createModuleLogger("vcp-connector/store");

export const useVcpStore = defineStore("vcp-connector", () => {
  const startup = useStartupStore();
  const startupTask = computed(() =>
    startup.snapshot?.tasks.find((task) => task.id === "vcp-connector")
  );
  const autoConnect = computed({
    get: () => startupTask.value?.state.enabled ?? false,
    set: (enabled: boolean) => {
      void setAutoConnect(enabled);
    },
  });

  // 检查是否为分离的消息监控窗口
  // 路径格式通常为 /detached-component/vcp-connector:monitor
  const isDetachedMonitor = window.location.pathname.includes(
    "vcp-connector:monitor"
  );

  // 标记监控面板是否在主窗口中已经分离（由主窗口维护）
  const isMonitorDetached = ref(false);

  // 监听全局分离状态，同步 isMonitorDetached
  const { detachedComponents } = useDetachedManager();
  watch(
    () => detachedComponents.value,
    (list) => {
      isMonitorDetached.value = list.includes("vcp-connector:monitor");
    },
    { immediate: true }
  );

  const runtime = useVcpRuntimeStore();
  const settings = useVcpSettings("connection", defaultVcpConfig);
  const { config } = settings;
  const savedConfig = computed(
    () => settings.savedConfig.value ?? defaultVcpConfig()
  );
  const connection = computed<ConnectionState>(
    () =>
      runtime.snapshot?.connection ?? {
        status: "disconnected",
        reconnectAttempts: 0,
      }
  );
  const isConnecting = computed(() => connection.value.status === "connecting");
  const isDistributedConnecting = computed(
    () => runtime.snapshot?.endpoints.distributed === "connecting"
  );
  const selectedStatuses = computed(() => {
    const endpoints = runtime.snapshot?.endpoints;
    if (!endpoints) return [];
    switch (savedConfig.value.mode) {
      case "observer":
        return [endpoints.observer, endpoints.log];
      case "distributed":
        return [endpoints.distributed];
      default:
        return Object.values(endpoints);
    }
  });
  const connectionError = computed(() => {
    const snapshot = runtime.snapshot;
    const statuses = selectedStatuses.value;
    if (!snapshot || statuses.every((status) => status === "connected"))
      return "";
    if (statuses.includes("connecting")) return "";
    if (
      snapshot.desired &&
      statuses.some((status) => status === "error" || status === "disconnected")
    )
      return "VCP 连接未就绪，请检查服务端地址、密钥和网络后重试";
    if (startupTask.value?.state.autoDisabled)
      return "VCP 自动连接已停用。可手动重连，或重新勾选自动连接。";
    return startupTask.value?.state.lastError ?? "";
  });
  const filter = ref<FilterState>({
    types: [
      "RAG_RETRIEVAL_DETAILS",
      "META_THINKING_CHAIN",
      "AGENT_PRIVATE_CHAT_PREVIEW",
      "AI_MEMO_RETRIEVAL",
      "PLUGIN_STEP_STATUS",
      "vcp_log",
    ],
    keyword: "",
    paused: false,
  });

  const frozenMessages = shallowRef<VcpMessage[]>([]);
  const messages = computed(() =>
    filter.value.paused
      ? frozenMessages.value
      : (runtime.snapshot?.messages ?? [])
  );
  const stats = computed<MessageStats>(() => {
    const list = messages.value;
    const count = (type: VcpMessageType) =>
      list.filter((m) => m.type === type).length;
    return {
      totalCount: list.length,
      ragCount: count("RAG_RETRIEVAL_DETAILS"),
      chainCount: count("META_THINKING_CHAIN"),
      agentCount: count("AGENT_PRIVATE_CHAT_PREVIEW"),
      memoCount: count("AI_MEMO_RETRIEVAL"),
      pluginCount: count("PLUGIN_STEP_STATUS"),
      logCount: count("vcp_log"),
      messagesPerMinute: list.filter((m) => m.timestamp >= Date.now() - 60000)
        .length,
    };
  });
  watch(
    () => runtime.snapshot,
    (next, before) => {
      if (
        !next ||
        !before ||
        next.generation !== before.generation ||
        isDetachedMonitor
      )
        return;
      const count = next.sequence - before.sequence;
      if (count > 0)
        for (const message of next.messages.slice(-count))
          handleVcpMessageNotification(message);
    }
  );
  function matchesKeyword(text: string | undefined, keyword: string): boolean {
    return text?.toLowerCase().includes(keyword) ?? false;
  }

  const filteredMessages = computed(() => {
    let result = messages.value;

    if (filter.value.types.length > 0) {
      result = result.filter((msg) => filter.value.types.includes(msg.type));
    }

    if (filter.value.keyword) {
      const keyword = filter.value.keyword.toLowerCase();
      result = result.filter((msg) => {
        switch (msg.type) {
          case "RAG_RETRIEVAL_DETAILS": {
            const m = msg as RagRetrievalMessage;
            return (
              matchesKeyword(m.query, keyword) ||
              matchesKeyword(m.dbName, keyword) ||
              m.results?.some((r) => matchesKeyword(r.text, keyword))
            );
          }
          case "META_THINKING_CHAIN": {
            const m = msg as ThinkingChainMessage;
            return (
              matchesKeyword(m.query, keyword) ||
              matchesKeyword(m.chainName, keyword)
            );
          }
          case "AGENT_PRIVATE_CHAT_PREVIEW": {
            const m = msg as AgentChatPreviewMessage;
            return (
              matchesKeyword(m.agentName, keyword) ||
              matchesKeyword(m.query, keyword) ||
              matchesKeyword(m.response, keyword)
            );
          }
          case "AI_MEMO_RETRIEVAL": {
            const m = msg as AiMemoRetrievalMessage;
            return matchesKeyword(m.extractedMemories, keyword);
          }
          case "PLUGIN_STEP_STATUS": {
            const m = msg as PluginStepStatusMessage;
            return (
              matchesKeyword(m.pluginName, keyword) ||
              matchesKeyword(m.stepName, keyword)
            );
          }
          case "vcp_log": {
            const m = msg as VcpLogMessage;
            return (
              matchesKeyword(m.data?.content, keyword) ||
              matchesKeyword(m.data?.tool_name, keyword) ||
              matchesKeyword(m.data?.source, keyword)
            );
          }
          default:
            return false;
        }
      });
    }

    return result;
  });

  function updateConfig(newConfig: Partial<VcpConfig>) {
    settings.update(newConfig);
  }

  function updateNotificationMode(
    type: Exclude<VcpMessageType, "UNKNOWN">,
    mode?: VcpNotificationMode
  ) {
    const notificationModes = { ...config.value.notificationModes };

    if (mode) {
      notificationModes[type] = mode;
    } else {
      delete notificationModes[type];
    }

    updateConfig({ notificationModes });
  }

  function getNotificationMode(
    type: Exclude<VcpMessageType, "UNKNOWN">
  ): VcpNotificationMode {
    return (
      savedConfig.value.notificationModes[type] ??
      savedConfig.value.notificationMode
    );
  }

  function summarizeLogContent(content: string, maxLen = 80): string {
    if (!content) return "";
    const flat = content.replace(/\s+/g, " ").trim();
    if (flat.length <= maxLen) return flat;
    return flat.slice(0, maxLen) + "…";
  }

  interface VcpNotificationContent {
    title: string;
    content: string;
    summary: string;
    type: "success" | "error" | "warning" | "info";
  }

  function resolveLogNotificationType(
    status: string | undefined,
    searchText: string
  ): VcpNotificationContent["type"] {
    if (status === "error") return "error";
    if (status === "success") return "success";
    if (status === "warning") return "warning";

    const lowerSearchText = searchText.toLowerCase();
    if (
      lowerSearchText.includes("error") ||
      lowerSearchText.includes("failed") ||
      lowerSearchText.includes("错误") ||
      lowerSearchText.includes("失败")
    ) {
      return "error";
    }
    if (
      lowerSearchText.includes("warning") ||
      lowerSearchText.includes("警告")
    ) {
      return "warning";
    }
    if (
      lowerSearchText.includes("success") ||
      lowerSearchText.includes("成功") ||
      lowerSearchText.includes("完成") ||
      lowerSearchText.includes("归档")
    ) {
      return "success";
    }
    return "info";
  }

  function describeVcpMessage(msg: VcpMessage): VcpNotificationContent {
    switch (msg.type) {
      case "RAG_RETRIEVAL_DETAILS": {
        const query = msg.query || "（未提供查询）";
        return {
          title: "VCP RAG 检索",
          content: `数据库：${msg.dbName || "未命名"}\n查询：${query}\n命中：${msg.results?.length ?? 0} 条`,
          summary: `命中 ${msg.results?.length ?? 0} 条：${summarizeLogContent(query)}`,
          type: "info",
        };
      }
      case "META_THINKING_CHAIN": {
        const query = msg.query || "（未提供查询）";
        return {
          title: "VCP 元思考链",
          content: `链路：${msg.chainName || "未命名"}\n查询：${query}\n阶段：${msg.stages?.length ?? 0} 个`,
          summary: `${msg.chainName || "未命名"}：${summarizeLogContent(query)}`,
          type: "info",
        };
      }
      case "AGENT_PRIVATE_CHAT_PREVIEW":
        return {
          title: "VCP Agent 私聊预览",
          content: `Agent：${msg.agentName || "未命名"}\n请求：${msg.query || "（无）"}\n回复：${msg.response || "（无）"}`,
          summary: `${msg.agentName || "未命名"}：${summarizeLogContent(msg.query || msg.response)}`,
          type: "info",
        };
      case "AI_MEMO_RETRIEVAL":
        return {
          title: "VCP 记忆回溯",
          content: `模式：${msg.mode || "未命名"}\n日记：${msg.diaryCount ?? 0} 条\n内容：${msg.extractedMemories || "（无）"}`,
          summary: `回溯 ${msg.diaryCount ?? 0} 条日记：${summarizeLogContent(msg.extractedMemories)}`,
          type: "info",
        };
      case "PLUGIN_STEP_STATUS": {
        const type =
          msg.status === "failed"
            ? "error"
            : msg.status === "completed"
              ? "success"
              : msg.status === "pending"
                ? "warning"
                : "info";
        return {
          title: "VCP 插件步骤",
          content: `插件：${msg.pluginName || "未命名"}\n步骤：${msg.stepName || "未命名"}\n状态：${msg.status}${msg.message ? `\n说明：${msg.message}` : ""}`,
          summary: `${msg.pluginName || "未命名"} · ${msg.stepName || "未命名"}：${msg.status}`,
          type,
        };
      }
      case "vcp_log": {
        const content = msg.data?.content || "";
        const structured = tryParseStructuredContent(content);
        const displayContent = structured?.formatted ?? content;
        const summarySource = structured?.textContent ?? content;
        const effectiveStatus = msg.data?.status ?? structured?.status;
        const effectiveToolName = msg.data?.tool_name ?? structured?.moduleName;
        const searchText = structured?.textContent ?? content;
        const taskIdMatch = searchText.match(
          /(?:task_id|任务)\s*[:：]?\s*(\d+)/i
        );
        const taskId = taskIdMatch ? taskIdMatch[1] : null;
        const type = resolveLogNotificationType(effectiveStatus, searchText);
        const toolPrefix = effectiveToolName ? `[${effectiveToolName}] ` : "";

        return {
          title: taskId
            ? `VCP 任务通知 (ID: ${taskId})`
            : type === "error"
              ? "VCP 执行错误"
              : type === "success"
                ? "VCP 工具执行完成"
                : "VCP 运行日志",
          content: `${toolPrefix}${displayContent}`,
          summary: `${toolPrefix}${summarizeLogContent(summarySource) || "收到运行日志"}`,
          type,
        };
      }
    }
  }

  function handleVcpMessageNotification(msg: VcpMessage) {
    const mode = getNotificationMode(msg.type);
    if (mode === "off") return;

    const notification = describeVcpMessage(msg);

    if (mode === "floating" || mode === "both") {
      customMessage[notification.type](notification.summary);
    }

    if (mode === "center" || mode === "both") {
      const notify = useNotification();
      notify[notification.type](notification.title, notification.content, {
        source: "VCP",
        metadata: {
          data: { vcpMessageType: msg.type },
        },
      });
    }
  }

  let commandEpoch = 0;
  async function requestConnection(method: "connect" | "reconnect") {
    const epoch = ++commandEpoch;
    if ((await settings.flush()) && epoch === commandEpoch)
      return runtime.command(method);
    return false;
  }
  async function setAutoConnect(enabled: boolean) {
    const epoch = commandEpoch;
    if (!(await startup.setEnabled("vcp-connector", enabled))) return;
    if (!enabled || epoch !== commandEpoch) return;
    const statuses = selectedStatuses.value;
    if (
      statuses.includes("connecting") ||
      (statuses.length > 0 && statuses.every((status) => status === "connected"))
    )
      return;
    await requestConnection("connect");
  }
  function disconnect() {
    commandEpoch++;
    return runtime.command("disconnect");
  }
  async function clearMessages() {
    if (!(await runtime.clearMessages())) return false;
    frozenMessages.value = [];
    return true;
  }
  function setFilter(next: Partial<FilterState>) {
    if (next.paused === true && !filter.value.paused)
      frozenMessages.value = messages.value;
    filter.value = { ...filter.value, ...next };
  }
  function togglePause() {
    setFilter({ paused: !filter.value.paused });
  }
  function exportMessages() {
    return JSON.stringify(filteredMessages.value, null, 2);
  }
  function reloadMessages() {
    return runtime.reload();
  }
  const initPromise = (async () => {
    await Promise.all([
      settings.initialize(),
      runtime.initPromise,
      startup.initPromise,
    ]);
  })().catch((error) => logger.error("VCP 初始化失败", error));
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
    autoConnect,
    startupReady: computed(() => startup.ready),
    startupBusy: computed(() => startup.loading || startup.saving),
    isDetachedMonitor,
    isMonitorDetached,
    runtimeLoading: computed(() => runtime.loading),
    connectionError,
    runtimeError: computed(
      () =>
        runtime.error ||
        runtime.snapshot?.historyError ||
        runtime.snapshot?.error ||
        ""
    ),
    reloadRuntime: runtime.reload,
    connection,
    messages,
    filteredMessages,
    filter,
    stats,
    initPromise,
    updateConfig,
    updateNotificationMode,
    connect: () => requestConnection("connect"),
    disconnect,
    reconnect: () => requestConnection("reconnect"),
    isConnecting,
    isDistributedConnecting,
    clearMessages,
    setFilter,
    togglePause,
    exportMessages,
    reloadMessages,
  };
});
