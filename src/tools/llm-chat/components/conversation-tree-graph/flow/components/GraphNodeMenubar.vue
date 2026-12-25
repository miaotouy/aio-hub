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
import type { ScreenshotSelection } from "@/tools/llm-chat/components/screenshot/useMessageSelection";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { ref, computed, watch } from "vue";
import {
  Copy,
  Eye,
  EyeOff,
  Trash2,
  MessageSquare,
  RefreshCw,
  GitFork,
  AtSign,
  Menu,
  BarChart3,
  Download,
  Hash,
  Wand2,
  Database,
  StepForward,
  XCircle,
} from "lucide-vue-next";
import {
  ElTooltip,
  ElPopconfirm,
  ElDropdown,
  ElDropdownMenu,
  ElDropdownItem,
} from "element-plus";
import { useModelReselection } from "@/tools/llm-chat/composables/ui/useModelReselection";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatStore } from "../../../../stores/llmChatStore";
import { customMessage } from "@/utils/customMessage";
import { createModuleLogger } from "@/utils/logger";
import type { ChatMessageNode } from "../../../../../../shared/chat/types/message";
import ExportBranchDialog from "../../../export/ExportBranchDialog.vue";
import MessageDataEditor from "../../../message/MessageDataEditor.vue";

const logger = createModuleLogger("GraphNodeMenubar");

interface Props {
  isEnabled: boolean;
  isActiveLeaf: boolean;
  role: "user" | "assistant" | "system" | "tool";
  modelId?: string;
  profileId?: string;
  messageId: string;
  scopeLabel?: string;
}

interface Emits {
  (e: "copy"): void;
  (e: "toggle-enabled"): void;
  (e: "delete"): void;
  (e: "view-detail", event: MouseEvent): void;
  (
    e: "regenerate",
    options?: { modelId?: string; profileId?: string },
    memberId?: string
  ): void;
  (e: "create-branch"): void;
  (e: "interaction-active-change", active: boolean): void;
  (e: "screenshot", picks?: ScreenshotSelection): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();

const store = useLlmChatStore();
const isGenerating = computed(() => store.isNodeGenerating(props.messageId));
const handleAbort = () => store.abortNodeGeneration(props.messageId);

const isUserOrAssistant = computed(
  () =>
    props.role === "user" || props.role === "assistant" || props.role === "tool"
);
const isAssistantMessage = computed(() => props.role === "assistant");

// 导出对话框
const showExportDialog = ref(false);

// 数据编辑对话框
const showDataEditor = ref(false);

const isMoreMenuOpen = ref(false);
const isDeleteConfirmOpen = ref(false);
// 全局模型选择弹窗打开期间必须保持 menubar 挂载：
// 选完模型后要在此组件上下文中异步 emit("regenerate")，
// 若 menubar 被悬停超时卸载，Vue 会丢弃已卸载组件的 emit 事件。
const isModelSelectOpen = ref(false);

watch(
  [
    showExportDialog,
    showDataEditor,
    isMoreMenuOpen,
    isDeleteConfirmOpen,
    isModelSelectOpen,
  ],
  ([
    exportVisible,
    editorVisible,
    moreMenuOpen,
    deleteConfirmOpen,
    modelSelectOpen,
  ]) => {
    emit(
      "interaction-active-change",
      exportVisible ||
        editorVisible ||
        moreMenuOpen ||
        deleteConfirmOpen ||
        modelSelectOpen
    );
  },
  { flush: "sync" }
);

const handleCopy = () => emit("copy");
const handleToggleEnabled = () => emit("toggle-enabled");
const handleDelete = () => emit("delete");
const handleViewDetail = (event: MouseEvent) => emit("view-detail", event);
const handleRegenerate = () => {
  if (isGenerating.value) return;
  // 检查是否有临时模型
  const temporaryModel = getTemporaryModelPayload();

  if (temporaryModel) {
    emit("regenerate", temporaryModel);
  } else {
    emit("regenerate");
  }
};
const handleCreateBranch = () => {
  if (!isGenerating.value) emit("create-branch");
};

const { currentAgentId } = useLlmChatUiState();
const { getTemporaryModelPayload, openModelReselectDialog } =
  useModelReselection();
const agentStore = useAgentStore();

// 续写消息
const handleContinue = () => {
  if (isGenerating.value) return;
  const temporaryModel = getTemporaryModelPayload();

  if (temporaryModel) {
    store.continueGeneration(props.messageId, temporaryModel);
  } else {
    store.continueGeneration(props.messageId);
  }
};

// 上下文分析
const handleAnalyzeContext = () => {
  logger.info("上下文分析", { nodeId: props.messageId });
  store.contextAnalyzerNodeId = props.messageId;
  store.contextAnalyzerVisible = true;
};

// 重新计算 Token
const handleRecalculateTokens = async () => {
  const fullSession = store.currentFullSession;
  if (!fullSession) return;

  logger.info("重新计算 Token", { nodeId: props.messageId });
  try {
    await store.recalculateNodeTokens(
      fullSession.index,
      fullSession.detail,
      props.messageId
    );
    customMessage.success("Token 重新计算完成");
  } catch (error) {
    logger.error("重新计算 Token 失败", error, { nodeId: props.messageId });
    customMessage.error(
      error instanceof Error ? error.message : "重新计算失败，请稍后重试"
    );
  }
};

// 重新解析工具
const handleReparseTools = async () => {
  try {
    await store.reparseNodeTools(props.messageId, {
      temporaryModel: getTemporaryModelPayload(),
    });
  } catch (error) {
    logger.error("重新解析工具失败", error);
    customMessage.error(error instanceof Error ? error.message : "重新解析工具失败");
  }
};

// 获取当前预设消息列表
const currentPresetMessages = computed(() => {
  if (!currentAgentId.value) return [];
  const agent = agentStore.getAgentById(currentAgentId.value);
  if (!agent?.presetMessages) return [];
  return agent.presetMessages.filter(
    (msg: ChatMessageNode) =>
      msg.isEnabled !== false && msg.type !== "chat_history"
  );
});

// 计算预设消息数量
const presetCount = computed(() => currentPresetMessages.value.length);

// 处理选择模型并重新生成
const handleSelectModelAndRegenerate = async () => {
  if (isGenerating.value) return;
  const targetId = props.messageId;
  // 弹窗打开期间保持 menubar 挂载，防止悬停超时卸载后 emit 丢失
  isModelSelectOpen.value = true;
  try {
    // 回显链：节点自身 -> 临时模型 -> 当前智能体默认
    const result = await openModelReselectDialog({
      modelId: props.modelId,
      profileId: props.profileId,
    });
    if (result && !store.isNodeGenerating(targetId)) {
      emit(
        "regenerate",
        {
          modelId: result.model.id,
          profileId: result.profile.id,
        },
        targetId
      );
    }
  } finally {
    isModelSelectOpen.value = false;
  }
};
</script>

<template>
  <div class="graph-node-menubar">
    <span v-if="scopeLabel" class="scope-label">{{ scopeLabel }}</span>
    <!-- 查看详情 -->
    <el-tooltip content="查看详情" placement="bottom" :show-after="300">
      <button class="menu-btn" aria-label="查看详情" @click="handleViewDetail">
        <MessageSquare :size="16" />
      </button>
    </el-tooltip>

    <!-- 更多菜单 -->
    <el-tooltip content="更多操作" placement="bottom" :show-after="300">
      <div>
        <el-dropdown
          :persistent="false"
          trigger="click"
          placement="bottom"
          @visible-change="(visible: boolean) => (isMoreMenuOpen = visible)"
        >
          <button class="menu-btn">
            <Menu :size="16" />
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item
                v-if="isUserOrAssistant && !isGenerating"
                @click="handleContinue"
              >
                <div class="dropdown-item-content">
                  <StepForward :size="16" />
                  <span>续写消息</span>
                </div>
              </el-dropdown-item>
              <el-dropdown-item @click="handleAnalyzeContext">
                <div class="dropdown-item-content">
                  <BarChart3 :size="16" />
                  <span>上下文分析</span>
                </div>
              </el-dropdown-item>
              <el-dropdown-item @click="showExportDialog = true">
                <div class="dropdown-item-content">
                  <Download :size="16" />
                  <span>导出分支</span>
                </div>
              </el-dropdown-item>
              <el-dropdown-item
                v-if="isUserOrAssistant"
                @click="handleRecalculateTokens"
              >
                <div class="dropdown-item-content">
                  <Hash :size="16" />
                  <span>重新计算 Token</span>
                </div>
              </el-dropdown-item>
              <el-dropdown-item
                v-if="isAssistantMessage"
                @click="handleReparseTools"
              >
                <div class="dropdown-item-content">
                  <Wand2 :size="16" />
                  <span>重新解析工具</span>
                </div>
              </el-dropdown-item>
              <el-dropdown-item @click="showDataEditor = true">
                <div class="dropdown-item-content">
                  <Database :size="16" />
                  <span>数据编辑 (高级)</span>
                </div>
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </el-tooltip>

    <!-- 复制内容 -->
    <el-tooltip content="复制内容" placement="bottom" :show-after="300">
      <button class="menu-btn" @click="handleCopy">
        <Copy :size="16" />
      </button>
    </el-tooltip>

    <el-tooltip
      v-if="isGenerating"
      content="停止生成"
      placement="bottom"
      :show-after="300"
    >
      <button
        class="menu-btn menu-btn-abort"
        aria-label="停止生成"
        @click="handleAbort"
      >
        <XCircle :size="16" />
      </button>
    </el-tooltip>

    <!-- 创建分支 -->
    <el-tooltip
      v-if="isUserOrAssistant && !isGenerating"
      content="创建分支"
      placement="bottom"
      :show-after="300"
    >
      <button
        class="menu-btn"
        aria-label="创建分支"
        @click="handleCreateBranch"
      >
        <GitFork :size="16" />
      </button>
    </el-tooltip>

    <!-- 重新生成 -->
    <el-tooltip
      v-if="isUserOrAssistant && !isGenerating"
      :content="role === 'user' ? '重新生成回复' : '重新生成'"
      placement="bottom"
      :show-after="300"
    >
      <button class="menu-btn" aria-label="重新生成" @click="handleRegenerate">
        <RefreshCw :size="16" />
      </button>
    </el-tooltip>

    <!-- 指定模型重新生成 -->
    <el-tooltip
      v-if="isUserOrAssistant && !isGenerating"
      content="指定模型重新生成"
      placement="bottom"
      :show-after="300"
    >
      <button
        class="menu-btn"
        aria-label="指定模型重新生成"
        @click="handleSelectModelAndRegenerate"
      >
        <AtSign :size="16" />
      </button>
    </el-tooltip>

    <!-- 启用/禁用 -->
    <el-tooltip
      :content="isEnabled ? '禁用此消息' : '启用此消息'"
      placement="bottom"
      :show-after="300"
    >
      <button
        class="menu-btn"
        :class="{ 'menu-btn-highlight': !isEnabled }"
        @click="handleToggleEnabled"
      >
        <Eye v-if="!isEnabled" :size="16" />
        <EyeOff v-else :size="16" />
      </button>
    </el-tooltip>

    <!-- 删除 -->
    <el-popconfirm
      v-model:visible="isDeleteConfirmOpen"
      title="确定要删除此节点吗？"
      confirm-button-text="删除"
      cancel-button-text="取消"
      confirm-button-type="danger"
      width="200"
      @confirm="handleDelete"
    >
      <template #reference>
        <div class="delete-btn-wrapper">
          <el-tooltip content="删除节点" placement="bottom" :show-after="300">
            <button class="menu-btn menu-btn-danger">
              <Trash2 :size="16" />
            </button>
          </el-tooltip>
        </div>
      </template>
    </el-popconfirm>

    <!-- 导出对话框 -->
    <ExportBranchDialog
      v-if="showExportDialog"
      v-model:visible="showExportDialog"
      :preset-count="presetCount"
      :session="store.currentSessionDetail"
      :session-index="store.currentSession"
      :message-id="props.messageId"
      @screenshot="emit('screenshot', $event)"
    />

    <!-- 数据编辑对话框 -->
    <MessageDataEditor
      v-if="showDataEditor"
      v-model="showDataEditor"
      :message-id="props.messageId"
    />
  </div>
</template>

<style scoped>
.graph-node-menubar {
  display: flex;
  align-items: center;
  gap: 4px;
  opacity: 1;
  transition: opacity 0.2s ease;
  padding: 4px;
  border-radius: 8px;
  background-color: var(--container-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
  z-index: 10;
}

.menu-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background-color: transparent;
  color: var(--text-color-secondary);
  cursor: pointer;
  transition: all 0.2s ease;
}

.menu-btn:hover {
  background-color: var(--hover-bg);
  color: var(--text-color);
}

.menu-btn-highlight {
  background-color: var(--primary-color);
  color: white;
}

.menu-btn-highlight:hover {
  opacity: 0.8;
}

.menu-btn-abort {
  color: var(--error-color);
}

.menu-btn-abort:hover {
  background-color: color-mix(
    in srgb,
    var(--error-color) 15%,
    var(--container-bg)
  );
}

.menu-btn-danger:hover {
  background-color: var(--error-color);
  color: white;
}

.delete-btn-wrapper {
  display: flex;
  align-items: center;
  justify-content: center;
}

.dropdown-item-content {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}
.scope-label {
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-color-secondary);
  padding-inline: 4px;
}
</style>
