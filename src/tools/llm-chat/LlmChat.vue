<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts">
import {
  onMounted,
  onUnmounted,
  onActivated,
  onDeactivated,
  nextTick,
  computed,
  ref,
  watch,
  defineAsyncComponent,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { listen } from "@/platform/native/events";
import { useMessageInputStore } from "./stores/messageInputStore";
import { useLlmChatStore } from "./stores/llmChatStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useUserProfileStore } from "./stores/userProfileStore";
import { useDetachedManager } from "@/composables/useDetachedManager";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useLlmChatUiState } from "./composables/ui/useLlmChatUiState";
import { useChatSettings } from "./composables/settings/useChatSettings";
import { useStateSyncEngine } from "@/composables/useStateSyncEngine";
import { CHAT_STATE_KEYS, createChatSyncConfig } from "./types/sync";
import ChatWorkspace from "./components/ChatWorkspace.vue";
import { useChatWorkspace } from "./composables/ui/useChatWorkspace";
import SidebarToggleIcon from "@/components/icons/SidebarToggleIcon.vue";
import LlmChatSkeleton from "./components/LlmChatSkeleton.vue";
const ChatNavigationSidebar = defineAsyncComponent(
  () => import("./components/sidebar/ChatNavigationSidebar.vue")
);
const ContextAnalyzerDialog = defineAsyncComponent(
  () => import("./components/context-analyzer/ContextAnalyzerDialog.vue")
);
import { createModuleLogger } from "@utils/logger";
import { createModuleErrorHandler } from "@utils/errorHandler";
import { initializeMacroEngine } from "./macro-engine";
import { initAgentAssetCache } from "./utils/agentAssetUtils";
import { useChatInputManager } from "./composables/input/useChatInputManager";
import { useModelSelectDialog } from "@/composables/useModelSelectDialog";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useChatEntryPreparation } from "./composables/ui/useChatEntryPreparation";
import type { ModelIdentifier } from "../../shared/chat/llm";
import type { SessionMentions } from "@/shared/chat/session-mentions";
import { customMessage } from "@/utils/customMessage";
import { reportSendFailure } from "./services/composerFeedback";
import { ElMessageBox } from "element-plus";
import { save } from "@/platform/native/dialog";
import { saveChatCorruptionDiagnostics } from "@/services/backend-chat-output-client";
import { revealItemInDir } from "@/platform/native/opener";

const ToolbarCustomizeDialog = defineAsyncComponent(
  () => import("./components/message-input/toolbar/ToolbarCustomizeDialog.vue")
);
const messageInputStore = useMessageInputStore();

const logger = createModuleLogger("LlmChat");
const errorHandler = createModuleErrorHandler("LlmChat");
const isLoading = ref(true);
const store = useLlmChatStore();
const agentStore = useAgentStore();
const userProfileStore = useUserProfileStore();
const chatSettings = useChatSettings();
const bus = useWindowSyncBus();
const inputManager = useChatInputManager();
const { open: openModelSelectDialog } = useModelSelectDialog();
const { loadProfiles } = useLlmProfiles();
const { ensureChatEntryReady } = useChatEntryPreparation();
const isPreparingSend = ref(false);
const isClearingEmptySessions = ref(false);
const isRefreshingSessionIndex = ref(false);
const sessionRecoveryMessage = computed(() => {
  const { status, scannedSessionCount, failedSessionCount } =
    store.sessionRecovery;
  if (status === "recovering") {
    return `已扫描 ${scannedSessionCount} 个会话，发现 ${failedSessionCount} 个损坏文件。`;
  }
  return "会话索引损坏，正在等待恢复或手动重试。";
});

// 检测当前窗口类型
const isInDetachedToolWindow = bus.windowType === "detached-tool";
logger.info("LlmChat 窗口类型", {
  windowType: bus.windowType,
  isInDetachedToolWindow,
});

// Chat 状态源由窗口根的 SyncServiceProvider 持有，工作区分离期间持续存活。

import { useResizable } from "@/composables/useResizable";

import { useWindowRail } from "@/composables/useWindowShell";
import { usePageActivity } from "@/composables/usePageActivity";
import ChatWallpaper from "@/appearance/ChatWallpaper.vue";
import AppearanceSlot from "@/appearance/AppearanceSlot.vue";
import { useChatAppearance } from "@/appearance/useChatAppearance";
const appearance = useChatAppearance();
const rail = useWindowRail();
const pageActive = usePageActivity();
// UI状态持久化
const {
  isLeftSidebarCollapsed,
  leftSidebarWidth,
  currentAgentId: uiCurrentAgentId,
  pendingChatAgentId,
  applyPendingChatAgent,
  loadUiState,
  startWatching,
} = useLlmChatUiState();

// ===== 侧边栏拖拽调整宽度 =====
const { isResizing: isDraggingLeft, startResize: handleLeftDragStart } =
  useResizable({
    size: leftSidebarWidth,
    minSize: 200,
    maxSize: 600,
    direction: "left",
  });

// 分离组件管理
const { isDetached } = useDetachedManager();

// 对话区域是否已分离的状态
const workspace = useChatWorkspace();
const isChatAreaDetached = computed(() => isDetached("llm-chat:chat-area"));
const route = useRoute();
const router = useRouter();
const chatWorkspace = ref<InstanceType<typeof ChatWorkspace>>();
const pendingSource = ref<{
  sessionId: string;
  nodeId?: string;
  externalTaskId?: string;
}>();
const active = ref(true);
onActivated(() => {
  active.value = true;
});
onDeactivated(() => {
  active.value = false;
});
let sourceListener: (() => void) | undefined;
if (isInDetachedToolWindow) {
  onMounted(async () => {
    sourceListener = await listen<{ sessionId: string; nodeId?: string }>(
      "open-chat-call-source",
      ({ payload }) => {
        pendingSource.value = payload;
      }
    );
  });
  onUnmounted(() => sourceListener?.());
}
watch(
  () =>
    [
      route.path,
      route.query.sessionId,
      route.query.nodeId,
      route.query.externalTaskId,
    ] as const,
  ([path, sessionId, nodeId, externalTaskId]) => {
    if (path === "/llm-chat" && typeof sessionId === "string")
      pendingSource.value = {
        sessionId,
        nodeId: typeof nodeId === "string" ? nodeId : undefined,
        externalTaskId:
          typeof externalTaskId === "string" ? externalTaskId : undefined,
      };
  },
  { immediate: true }
);
watch(
  [pendingSource, isLoading, active],
  async ([target, loading, available]) => {
    if (!target || loading || !available) return;
    try {
      await store.switchSession(target.sessionId);
      if (
        pendingSource.value !== target ||
        store.currentSessionId !== target.sessionId
      )
        return;
      const id = target.nodeId;
      if (id && store.currentSessionDetail?.nodes[id]) {
        if (!store.currentActivePathWithPresets.some((node) => node.id === id))
          store.switchBranch(id, target.sessionId);
        await nextTick();
        if (pendingSource.value === target && active.value)
          await chatWorkspace.value?.scrollToMessage(
            id,
            target.externalTaskId,
            () => pendingSource.value === target && active.value
          );
      }
    } catch (error) {
      errorHandler.error(error, "无法打开来源会话，请稍后重试");
    } finally {
      if (pendingSource.value === target) {
        pendingSource.value = undefined;
        if (
          route.path === "/llm-chat" &&
          route.query.sessionId === target.sessionId
        ) {
          const {
            sessionId: _session,
            nodeId: _node,
            externalTaskId: _task,
            ...query
          } = route.query;
          void router.replace({ path: route.path, query });
        }
      }
    }
  },
  { flush: "post" }
);
// 组件挂载时的初始化逻辑
onMounted(async () => {
  isLoading.value = true;

  // 初始化宏引擎（全局一次）
  initializeMacroEngine();
  // 初始化 agent 资产缓存（必须在加载智能体数据之前）
  // 这样后续渲染 agent 资产时可以同步解析路径
  await initAgentAssetCache();

  // 加载并启动UI状态的持久化
  await loadUiState();
  workspace.restorePreferences();
  startWatching();

  // 根据窗口类型执行不同的初始化策略
  if (bus.windowType === "main") {
    // ================== 主窗口初始化 ==================
    logger.info("主窗口：开始加载核心数据...");
    try {
      // 1. 先加载所有核心数据
      // 模型渠道必须先加载完成，Agent Store 才能在首次启动时创建默认智能体。
      await loadProfiles();
      await Promise.all([
        agentStore.loadAgents(),
        userProfileStore.loadProfiles(),
        store.loadSessions(),
        chatSettings.loadSettings(),
      ]);

      await applyPendingChatAgent();

      // 确保当前选中的智能体详情被加载
      if (uiCurrentAgentId.value) {
        await agentStore.loadAgentDetails(uiCurrentAgentId.value);
      }

      logger.info("主窗口：核心数据加载完成", {
        sessionCount: store.sessions.length,
        agentCount: agentStore.agents.length,
        profileCount: userProfileStore.profiles.length,
        settingsLoaded: chatSettings.isLoaded.value,
      });

      // 2. 状态同步引擎已由 useLlmChatSync 自动管理
      logger.info("主窗口：状态同步服务已激活");

      // 3. 处理初始会话与首次使用引导。
      await ensureChatEntryReady();
      const preferences = useLlmChatUiState();
      if (preferences.openParametersOnLoad.value) {
        const expanded = preferences.sidePaneExpanded.value;
        workspace.openPanel("parameters");
        workspace.setExpanded(expanded);
        preferences.openParametersOnLoad.value = false;
      }
    } catch (error) {
      errorHandler.handle(error, {
        userMessage: "主窗口初始化LLM Chat模块失败",
        showToUser: false,
      });
    } finally {
      isLoading.value = false;
    }
  } else {
    // ================== 分离窗口初始化 ==================
    logger.info("分离窗口：开始独立加载核心数据...");
    try {
      // 会话状态由 useLlmChatStateConsumer 经 WindowSyncBus 提供；分离窗口
      // 不得重新读取会话目录或触发任何 llm-chat 持久化路径。
      await Promise.all([
        agentStore.loadAgents(),
        userProfileStore.loadProfiles(),
        chatSettings.loadSettings(),
      ]);

      // 确保当前选中的智能体详情被加载
      if (uiCurrentAgentId.value) {
        await agentStore.loadAgentDetails(uiCurrentAgentId.value);
      }

      logger.info("分离窗口：核心数据加载完成", {
        sessionCount: store.sessions.length,
        agentCount: agentStore.agents.length,
        profileCount: userProfileStore.profiles.length,
        settingsLoaded: chatSettings.isLoaded.value,
      });

      // 2. 状态同步引擎已由 useLlmChatSync 自动管理
      logger.info("分离窗口：状态同步服务已激活（用于跨窗口同步）");
    } catch (error) {
      errorHandler.handle(error, {
        userMessage: "分离窗口初始化LLM Chat模块失败",
        showToUser: false,
      });
    } finally {
      isLoading.value = false;
    }
  }
});
// 从渠道页明确返回时只准备草稿，发送仍由输入框触发。
watch([active, isLoading, () => route.fullPath], async () => {
  if (
    !active.value ||
    isLoading.value ||
    bus.windowType !== "main" ||
    route.path !== "/llm-chat" ||
    route.query.chooseModel !== "1"
  )
    return;
  const { chooseModel: _, ...query } = route.query;
  await router.replace({ path: route.path, query });
  if (active.value && route.path === "/llm-chat")
    await ensureChatEntryReady({ promptForModel: true });
});
// Cached Chat workspaces can receive an entry choice after initialization.
watch(pendingChatAgentId, async (agentId) => {
  if (!agentId || isLoading.value || bus.windowType !== "main") return;
  try {
    await applyPendingChatAgent();
  } catch (error) {
    errorHandler.handle(error as Error, { userMessage: "切换智能体失败" });
  }
});
// 监听当前选中的智能体ID，自动加载其详情
watch(
  () => uiCurrentAgentId.value,
  async (newId) => {
    if (newId) {
      logger.info("当前智能体变化，开始加载详情...", { agentId: newId });
      await agentStore.loadAgentDetails(newId);
    }
  },
  { immediate: true }
);

// 当前选中的智能体ID（独立于会话）
const currentAgentId = computed(() => uiCurrentAgentId.value || "");

// 动态注入智能体自定义样式（如会话变量样式）
const agentCustomStyles = computed(() => {
  const agent = agentStore.getAgentById(currentAgentId.value);
  if (!agent) return "";
  return agent.variableConfig?.customStyles || "";
});

// 处理发送消息
const handleSendMessage = async (payload: {
  sessionId?: string;
  parentId?: string;
  composer?: import("@/shared/runtime/chat-generation").ChatGenerationCommand["composer"];
  content: string;
  attachments?: any[];
  virtualAttachments?: import("../../shared/chat/types/virtual-attachment").VirtualTextAttachment[];
  temporaryModel?: ModelIdentifier | null;
  thinkingOverride?: import("@/shared/chat/llm").ThinkingOverride;
  knowledgeReference?:
    import("@/shared/knowledge/types").KnowledgeReference | null;
  sessionMentions?: SessionMentions;
  disableMacroParsing?: boolean;
}) => {
  if (isPreparingSend.value) return;
  const sessionId = payload.sessionId ?? store.currentSessionId ?? undefined;
  const parentId = payload.parentId ?? store.currentSessionDetail?.activeLeafId;
  isPreparingSend.value = true;
  try {
    const ready = await ensureChatEntryReady({
      promptForModel: true,
      temporaryModel: payload.temporaryModel,
    });
    if (!ready) return;
  } catch (error) {
    reportSendFailure(error);
    return;
  } finally {
    isPreparingSend.value = false;
  }
  await store.sendMessage(payload.content, {
    sessionId,
    parentId,
    composer: payload.composer,
    attachments: payload.attachments,
    virtualAttachments: payload.virtualAttachments,
    temporaryModel: payload.temporaryModel,
    thinkingOverride: payload.thinkingOverride,
    knowledgeReference: payload.knowledgeReference,
    sessionMentions: payload.sessionMentions,
    disableMacroParsing: payload.disableMacroParsing,
  }).catch(reportSendFailure);
};

// 处理输入补全
const handleCompleteInput = (
  content: string,
  options?: { modelId?: string; profileId?: string }
) => {
  store.completeInput(content, {
    ...options,
    sessionId: store.currentSessionId || undefined,
  });
};

// 处理续写模型选择
const handleSelectContinuationModel = async () => {
  let currentSelection = null;
  const continuationModel = inputManager.continuationModel.value;

  if (continuationModel) {
    const { getProfileById } = useLlmProfiles();
    const profile = getProfileById(continuationModel.profileId);
    if (profile) {
      const model = profile.models.find(
        (m: any) => m.id === continuationModel.modelId
      );
      if (model) {
        currentSelection = { profile, model };
      }
    }
  }

  const result = await openModelSelectDialog({
    dialogClass: "chat-model-dialog",
    current: currentSelection,
    initialCapabilities: { embedding: false, rerank: false },
  });
  if (result) {
    inputManager.setContinuationModel({
      profileId: result.profile.id,
      modelId: result.model.id,
    });
  }
};

// 处理新建会话
const handleNewSession = async (data: { agentId: string; name?: string }) => {
  await store.beginNewSession(data.agentId, data.name);
  logger.info("进入新会话草稿", data);
};

// 处理切换会话
const handleSwitchSession = async (sessionId: string) => {
  await store.switchSession(sessionId);
};

// 处理删除会话
const handleDeleteSession = (sessionId: string) => {
  store.deleteSession(sessionId);
};

const handleCancelSessionRecovery = () => {
  store.cancelIndexRecovery();
};

async function getSessionPersistenceStorage() {
  const { useChatStorageSeparated } =
    await import("./composables/storage/useChatStorageSeparated");
  return useChatStorageSeparated();
}

const handleOpenCorruptSessionsDirectory = async () => {
  try {
    const storage = await getSessionPersistenceStorage();
    await revealItemInDir(await storage.getCorruptSessionsDir());
  } catch (error) {
    errorHandler.error(error, "打开损坏会话目录失败");
  }
};

const handleExportCorruptionDiagnostics = async () => {
  try {
    const path = await save({
      defaultPath: "llm-chat-corruption-diagnostics.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!path) return;
    await saveChatCorruptionDiagnostics(path);
    customMessage.success("会话损坏诊断信息已导出");
  } catch (error) {
    errorHandler.error(error, "导出会话损坏诊断信息失败");
  }
};

const handleClearQuarantinedSessionFiles = async () => {
  try {
    await ElMessageBox.confirm(
      "将删除已隔离的损坏会话文件，但保留损坏清单。此操作不可撤销，是否继续？",
      "删除隔离文件",
      { type: "warning", lockScroll: false }
    );
  } catch {
    return;
  }
  try {
    const storage = await getSessionPersistenceStorage();
    const count = await storage.clearQuarantinedSessionFiles();
    customMessage.success(`已删除 ${count} 个隔离文件`);
  } catch (error) {
    errorHandler.error(error, "删除隔离会话文件失败");
  }
};

const handleClearEmptySessions = async (data?: {
  orderedSessionIds?: string[];
}) => {
  if (isClearingEmptySessions.value) return;

  isClearingEmptySessions.value = true;
  customMessage.info("正在清理空会话...");
  try {
    const count = await store.clearEmptySessions({
      preferredOrderIds: data?.orderedSessionIds,
    });
    if (count > 0) {
      customMessage.success(`已清理 ${count} 个空会话`);
    } else {
      customMessage.info("没有可清理的空会话");
    }
  } catch (error) {
    errorHandler.error(error, "清理空会话失败");
  } finally {
    isClearingEmptySessions.value = false;
  }
};

const handleRefreshSessionIndex = async () => {
  if (isRefreshingSessionIndex.value) return;

  isRefreshingSessionIndex.value = true;
  customMessage.info("正在刷新会话列表索引...");
  try {
    const result = await store.refreshSessionsIndex();
    if (result.cancelled) {
      customMessage.warning("会话索引修复已取消");
      return;
    }
    const details = [
      result.repairedCount > 0 ? `修复 ${result.repairedCount} 项` : "无需修复",
      result.failedCount > 0 ? `隔离 ${result.failedCount} 个损坏文件` : null,
    ]
      .filter(Boolean)
      .join("，");
    customMessage.success(`会话列表索引已刷新：${details}`);
  } catch (error) {
    errorHandler.error(error, "刷新会话列表索引失败");
  } finally {
    isRefreshingSessionIndex.value = false;
  }
};

// 处理重命名会话
const handleRenameSession = (data: { sessionId: string; newName: string }) => {
  store.updateSession(data.sessionId, { name: data.newName });
  logger.info("重命名会话", data);
};

// ==================== 状态同步到分离窗口 ====================
// 将关键参数（isSending, disabled）同步到分离的输入框窗口
const parametersToSync = computed(() => ({
  isSending: store.isCurrentSessionGenerating,
  // disabled 状态只取决于有无当前会话
  disabled: !store.currentSession || isPreparingSend.value,
}));

useStateSyncEngine(parametersToSync, {
  ...createChatSyncConfig(CHAT_STATE_KEYS.PARAMETERS),
  // 主窗口只推送，不接收
  autoPush: true,
});
</script>

<template>
  <div class="llm-chat-wrapper chat-root" v-bind="appearance">
    <ChatWallpaper v-if="pageActive" host="window" />
    <Teleport v-if="pageActive && rail?.target.value" :to="rail.target.value">
      <AppearanceSlot
        name="shell.rail.bottom"
        :rail-collapsed="rail.collapsed.value"
      />
    </Teleport>
    <AppearanceSlot name="root.background" />
    <AppearanceSlot name="root.foreground" />
    <div
      class="llm-chat-container chat-shell"
      :data-nav-collapsed="isLeftSidebarCollapsed"
    >
      <!-- Skeleton Loader -->
      <LlmChatSkeleton
        v-if="isLoading"
        :is-left-sidebar-collapsed="isLeftSidebarCollapsed"
        :is-right-sidebar-collapsed="true"
        :left-sidebar-width="leftSidebarWidth"
        :right-sidebar-width="0"
      />

      <!-- Actual Content -->
      <template v-else>
        <div
          v-if="store.sessionRecovery.status !== 'ready'"
          class="session-recovery-banner"
        >
          <el-alert
            :title="
              store.sessionRecovery.status === 'recovering'
                ? '正在后台恢复会话索引'
                : '会话索引需要恢复'
            "
            type="warning"
            :closable="false"
            show-icon
          >
            <template #default>
              <div class="session-recovery-content">
                <span>{{ sessionRecoveryMessage }}</span>
                <el-button
                  v-if="store.sessionRecovery.status === 'recovering'"
                  text
                  type="warning"
                  @click="handleCancelSessionRecovery"
                >
                  取消恢复
                </el-button>
                <el-button
                  text
                  type="warning"
                  @click="handleOpenCorruptSessionsDirectory"
                >
                  打开目录
                </el-button>
                <el-button
                  text
                  type="warning"
                  @click="handleExportCorruptionDiagnostics"
                >
                  导出诊断
                </el-button>
                <el-button
                  v-if="store.sessionRecovery.failedSessionCount > 0"
                  text
                  type="warning"
                  @click="handleClearQuarantinedSessionFiles"
                >
                  删除隔离文件
                </el-button>
              </div>
            </template>
          </el-alert>
        </div>

        <!-- 左侧边栏 -->
        <div
          v-if="!isLeftSidebarCollapsed"
          class="sidebar left-sidebar chat-sidebar"
          :style="{ width: `${leftSidebarWidth}px` }"
        >
          <div class="sidebar-content">
            <ChatNavigationSidebar
              :sessions="store.sessions"
              :current-session-id="store.currentSessionId"
              :is-clearing-empty-sessions="isClearingEmptySessions"
              :is-refreshing-session-index="isRefreshingSessionIndex"
              @switch="handleSwitchSession"
              @delete="handleDeleteSession"
              @clear-empty-sessions="handleClearEmptySessions"
              @refresh-session-index="handleRefreshSessionIndex"
              @new-session="handleNewSession"
              @rename="handleRenameSession"
            />
          </div>

          <!-- 拖拽分隔条 -->
          <div
            class="resize-handle right-handle chat-nav-resize"
            @mousedown="handleLeftDragStart"
            :class="{ dragging: isDraggingLeft }"
          ></div>

          <!-- 折叠按钮 -->
          <button
            type="button"
            aria-label="收起聊天导航"
            aria-expanded="true"
            class="collapse-button left-collapse chat-nav-toggle"
            @click="isLeftSidebarCollapsed = true"
          >
            <SidebarToggleIcon class="collapse-icon trapezoid" />
            <svg
              class="arrow-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
            >
              <polyline
                points="15 18 9 12 15 6"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
        </div>

        <!-- 中间内容区 -->
        <div class="main-content chat-main">
          <!-- 左侧边栏折叠时的展开按钮 -->
          <button
            type="button"
            aria-label="展开聊天导航"
            aria-expanded="false"
            v-if="isLeftSidebarCollapsed"
            class="expand-button left-expand chat-nav-toggle"
            @click="isLeftSidebarCollapsed = false"
          >
            <SidebarToggleIcon class="expand-icon trapezoid" />
            <svg
              class="arrow-icon expanded"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
            >
              <polyline
                points="9 18 15 12 9 6"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>

          <!-- ChatArea 组件 - 仅在未分离时显示 -->
          <ChatWorkspace
            v-if="!isChatAreaDetached"
            ref="chatWorkspace"
            :messages="store.currentActivePathWithPresets"
            :is-sending="store.isCurrentSessionGenerating"
            :disabled="
              isPreparingSend || store.sessionRecovery.status !== 'ready'
            "
            :current-agent-id="currentAgentId"
            :current-model-id="
              currentAgentId
                ? agentStore.getAgentById(currentAgentId)?.modelId
                : undefined
            "
            @send="handleSendMessage"
            @abort="store.abortNodeGeneration"
            @complete-input="handleCompleteInput"
            @select-continuation-model="handleSelectContinuationModel"
            @clear-continuation-model="inputManager.clearContinuationModel"
          />

          <!-- 分离后的占位提示 -->
          <div v-else class="detached-placeholder">
            <div class="placeholder-content">
              <svg
                class="placeholder-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
              >
                <rect
                  x="3"
                  y="3"
                  width="18"
                  height="18"
                  rx="2"
                  stroke-width="2"
                />
                <path d="M9 3v18M3 9h18M3 15h6M15 15h6" stroke-width="2" />
              </svg>
              <h3 class="placeholder-title">聊天工作区已分离</h3>
              <p class="placeholder-description">
                聊天与功能区已在悬浮窗中打开
              </p>
            </div>
          </div>
        </div>
      </template>
    </div>

    <!-- 智能体自定义样式注入 -->
    <component
      is="style"
      v-if="agentCustomStyles"
      id="agent-custom-styles"
      type="text/css"
    >
      {{ agentCustomStyles }}
    </component>

    <ToolbarCustomizeDialog v-if="messageInputStore.toolbarCustomizeVisible" />

    <!-- 上下文分析对话框 -->
    <ContextAnalyzerDialog
      v-if="store.contextAnalyzerVisible"
      v-model:visible="store.contextAnalyzerVisible"
      :node-id="store.contextAnalyzerNodeId"
      :session-index="store.currentSession"
      :session-detail="store.currentSessionDetail"
    />
  </div>
</template>

<style scoped>
.llm-chat-wrapper:not([data-chat-wallpaper="global"]),
.llm-chat-wrapper:has(> .chat-root-background:not(:empty)) {
  --workspace-surface: transparent;
}
.llm-chat-wrapper {
  position: relative;
  isolation: isolate;
  height: 100%;
  overflow: hidden;
}

.session-recovery-banner {
  position: absolute;
  z-index: 20;
  top: 12px;
  left: 50%;
  width: min(560px, calc(100% - 32px));
  transform: translateX(-50%);
}

.session-recovery-content {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.llm-chat-container {
  height: 100%;
  display: flex;
  position: relative;
}

/* 侧边栏 */
.sidebar {
  height: 100%;
  position: relative;
  flex-shrink: 0;
  display: flex;
}

.sidebar-content {
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

/* 拖拽分隔条 */
.resize-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 4px;
  cursor: col-resize;
  background-color: transparent;
  transition: background-color 0.2s;
  z-index: 10;
}

.resize-handle:hover,
.resize-handle.dragging {
  background-color: var(--primary-color);
}

.right-handle {
  right: 0;
}

.chat-nav-toggle {
  position: absolute;
  top: 50%;
  width: 32px;
  height: 100px;
  background: transparent;
  border: none;
  padding: 0;
  cursor: pointer;
  z-index: 100;
  color: var(--border-color);
  transition: color 0.3s;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
}
.chat-nav-toggle:hover {
  color: color-mix(in srgb, var(--primary-color) 40%, transparent);
}
.collapse-icon,
.expand-icon {
  width: 40px;
  height: 40px;
  display: block;
  position: absolute;
}
.arrow-icon {
  width: 12px;
  height: 12px;
  position: absolute;
  z-index: 1;
  color: var(--text-color-light);
  stroke: var(--text-color-light);
}
.left-collapse {
  right: -20px;
}
.left-expand {
  left: -12px;
}

/* 中间内容区 */
.main-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--chat-main-bg, var(--workspace-surface, var(--bg-color)));
  min-width: 0;
  position: relative;
}

/* ===== 骨架屏样式 ===== */
/* 分离后的占位样式 */
.detached-placeholder {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--chat-nav-bg, var(--card-bg));
  border: var(--border-width) solid var(--border-color);
}

.placeholder-content {
  text-align: center;
  padding: 48px 24px;
  max-width: 400px;
}

.placeholder-icon {
  width: 80px;
  height: 80px;
  margin: 0 auto 24px;
  color: var(--text-secondary);
  opacity: 0.6;
}

.placeholder-title {
  font-size: 20px;
  font-weight: 600;
  color: var(--text-primary);
  margin: 0 0 12px 0;
}

.placeholder-description {
  font-size: 14px;
  color: var(--text-secondary);
  margin: 0;
  line-height: 1.6;
}
</style>
