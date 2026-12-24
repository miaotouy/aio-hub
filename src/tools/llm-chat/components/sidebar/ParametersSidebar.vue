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
import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";

import { ref, computed } from "vue";
import { useChatParameterActions } from "../../composables/ui/useChatParameterActions";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { provideAgentAssetContext } from "@/tools/agent-manager/composables/useAgentAssetContext";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useChatInputManager } from "../../composables/input/useChatInputManager";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { useAgentModelContext } from "@/tools/agent-manager/composables/useAgentModelContext";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";
import { useResolvedAgentAvatar } from "@/tools/agent-manager/utils/agentAssetUtils";
import { parseModelCombo } from "@/utils/modelIdUtils";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import Avatar from "@/components/common/Avatar.vue";
import AgentPresetEditor from "@/tools/agent-manager/components/assets/AgentPresetEditor.vue";
import EditAgentDialog from "@/tools/agent-manager/components/management/EditAgentDialog.vue";
import { parameterEdit } from "@/tools/agent-manager/utils/parameterEdits";
import ModelParametersEditor from "@/tools/agent-manager/components/parameters/ModelParametersEditor.vue";
import ModelEditDialog from "@/views/Settings/llm-service/components/ModelEditDialog.vue";
import ConfigSection from "../common/ConfigSection.vue";
import { customMessage } from "@/utils/customMessage";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import type { LlmParameters } from "../../../../shared/chat/llm";
import type { AgentEditData } from "../../../../shared/agents/types";
import type { LlmModelInfo } from "@/types/llm-profiles";
import { Edit, Setting, ChatLineRound, Refresh } from "@element-plus/icons-vue";

const { currentAgentId } = useLlmChatUiState();
const agentStore = useAgentStore();
const chatStore = useLlmChatStore();
const { revision } = useLlmProfiles();
const actions = useChatParameterActions();
const errors = createModuleErrorHandler("ChatParameters");
const parameterDrafts = ref<Record<string, LlmParameters>>({});
const modelBindingDrafts = ref<Record<string, string>>({});
const presetDrafts = ref<Record<string, ChatMessageNode[]>>({});
const presetPinnedAgentId = ref<string | null>(null);
const presetAgentId = computed(
  () => presetPinnedAgentId.value ?? currentAgentId.value
);
const presetAgent = computed(() =>
  presetAgentId.value ? agentStore.getAgentById(presetAgentId.value) : null
);
provideAgentAssetContext(
  () => presetAgent.value,
  () => agentStore.agents
);
async function updateAgent(
  agentId: string,
  updates: Parameters<typeof actions.updateAgent>[1],
  message?: string
) {
  try {
    await actions.updateAgent(agentId, updates);
    if (message) customMessage.success(message);
  } catch (error) {
    errors.error(error, "保存智能体参数失败");
    throw error;
  }
}

// 获取当前智能体（从 store 读取）
const currentAgent = computed(() => {
  if (!currentAgentId.value) return null;
  return agentStore.getAgentById(currentAgentId.value);
});

const { temporaryModel } = useChatInputManager();
const { settings } = useChatSettings();
const { contextLengthLimit: usageWindow } = useAgentModelContext(
  () => temporaryModel.value ?? currentAgent.value
);
const agentAvatarSrc = useResolvedAgentAvatar(currentAgent);

const {
  currentProfile,
  currentModel,
  currentProviderType,
  contextLengthLimit,
} = useAgentModelContext(currentAgent);

// 当前选中的模型组合值
const selectedModelCombo = computed({
  get: () => {
    const agent = currentAgent.value;
    if (!agent) return "";
    return (
      modelBindingDrafts.value[agent.id] ??
      `${agent.profileId}:${agent.modelId}`
    );
  },
  set: (value: string) => {
    if (!value || !currentAgent.value || !currentAgentId.value) return;
    const [profileId, modelId] = parseModelCombo(value);
    const agentId = currentAgentId.value;
    modelBindingDrafts.value[agentId] = value;
    void updateAgent(agentId, { profileId, modelId }, "模型已更新")
      .then(() => {
        if (modelBindingDrafts.value[agentId] === value)
          delete modelBindingDrafts.value[agentId];
      })
      .catch(() => {});
  },
});

// 模型参数的双向绑定
const modelParameters = computed<LlmParameters>(
  () =>
    (currentAgentId.value
      ? parameterDrafts.value[currentAgentId.value]
      : undefined) ??
    currentAgent.value?.parameters ?? { maxTokens: DEFAULT_MAX_OUTPUT_TOKENS }
);
async function editParameters(value: LlmParameters, previous: LlmParameters) {
  const agentId = currentAgentId.value;
  if (!agentId) return;
  parameterDrafts.value[agentId] = value;
  const draft = parameterDrafts.value[agentId];
  try {
    await actions.editParameters(agentId, parameterEdit(previous, value));
  } catch (error) {
    errors.error(error, "保存智能体参数失败");
  } finally {
    if (parameterDrafts.value[agentId] === draft)
      delete parameterDrafts.value[agentId];
  }
}
// 折叠状态管理 - 使用 useLlmChatUiState
const { presetMessagesExpanded } = useLlmChatUiState();

// The preset editor keeps its opened Agent while a message draft is visible.
const presetMessages = computed(() =>
  presetAgentId.value
    ? (presetDrafts.value[presetAgentId.value] ??
      presetAgent.value?.presetMessages ??
      [])
    : []
);
async function savePresetMessages(value: ChatMessageNode[]) {
  const agentId = presetAgentId.value;
  if (!agentId) throw new Error("请先选择智能体");
  presetDrafts.value[agentId] = value;
  await updateAgent(agentId, {
    presetMessages: value,
    presetGroups: presetAgent.value?.presetGroups,
    presetSources: presetAgent.value?.presetSources,
    moduleConfig: presetAgent.value?.moduleConfig,
  });
  delete presetDrafts.value[agentId];
}
async function savePresetMessage(
  next: ChatMessageNode,
  previous: ChatMessageNode
) {
  if (!presetAgentId.value) throw new Error("请先选择智能体");
  await actions.savePreset(presetAgentId.value, next, previous);
}

// 编辑智能体弹窗
const showEditDialog = ref(false);
const editingAgent = ref<typeof currentAgent.value>(null);
const isRefreshingAgent = ref(false);

// 模型编辑弹窗
const showModelEditDialog = ref(false);
const modelEditTarget = ref<{
  profileId: string;
  modelId: string;
  revision: string | null;
  model: LlmModelInfo;
} | null>(null);

// 打开编辑弹窗
const openEditDialog = () => {
  editingAgent.value = currentAgent.value;
  showEditDialog.value = true;
};

const refreshCurrentAgentFromFile = async () => {
  const agent = currentAgent.value;
  if (!agent || isRefreshingAgent.value) return;

  const name = agent.displayName || agent.name;
  isRefreshingAgent.value = true;

  try {
    const result = await actions.refreshAgent(agent.id);

    if (result.cancelled) return;
    if (result.agent) {
      customMessage.success(`智能体 "${name}" 已从配置文件刷新`);
    } else if (result.missing) {
      customMessage.warning(`智能体 "${name}" 的配置文件不存在，未刷新`);
    } else if (result.removed) {
      customMessage.warning(`智能体 "${name}" 的配置文件不存在，已从列表移除`);
    } else {
      customMessage.error(`刷新智能体 "${name}" 失败`);
    }
  } catch (error) {
    customMessage.error(`刷新智能体 "${name}" 失败`);
  } finally {
    isRefreshingAgent.value = false;
  }
};

// 保存编辑的智能体
const handleSaveEdit = async (
  data: AgentEditData,
  options: { silent?: boolean; agentId?: string } = {}
) => {
  const targetId = options.agentId || editingAgent.value?.id;
  if (!targetId) return;

  await actions.saveAgent(targetId, data);

  if (!options.silent) {
    customMessage.success("智能体已更新");
  }
};

// 打开模型编辑弹窗
const openModelEditDialog = () => {
  if (!currentModel.value) {
    customMessage.warning("请先选择一个模型");
    return;
  }
  modelEditTarget.value = {
    profileId: currentProfile.value!.id,
    modelId: currentModel.value.id,
    revision: revision.value,
    model: JSON.parse(JSON.stringify(currentModel.value)),
  };
  showModelEditDialog.value = true;
};

// 保存模型编辑
const handleSaveModelEdit = async (updatedModel: LlmModelInfo) => {
  const target = modelEditTarget.value;
  if (!target) throw new Error("请重新打开模型编辑器");
  await actions.saveModel(
    target.profileId,
    target.modelId,
    updatedModel,
    target.revision
  );
  customMessage.success("模型配置已更新");
};
</script>

<template>
  <div class="parameters-sidebar-content">
    <div class="section-header">
      <div v-if="currentAgent" class="agent-header">
        <Avatar
          :src="agentAvatarSrc || ''"
          :alt="currentAgent.name"
          :size="48"
          shape="square"
          :radius="8"
          class="agent-icon"
        />
        <div class="agent-info">
          <h4>{{ currentAgent.displayName || currentAgent.name }}</h4>
          <p v-if="currentAgent.description" class="agent-description">
            {{ currentAgent.description }}
          </p>
        </div>
        <div class="agent-header-actions">
          <el-tooltip
            :content="
              isRefreshingAgent
                ? '正在从配置文件刷新...'
                : '从配置文件刷新智能体'
            "
            placement="bottom"
            :show-after="500"
          >
            <el-button
              size="small"
              :icon="Refresh"
              circle
              :loading="isRefreshingAgent"
              :disabled="isRefreshingAgent"
              @click="refreshCurrentAgentFromFile"
            />
          </el-tooltip>
          <el-tooltip content="编辑智能体" placement="bottom" :show-after="500">
            <el-button
              type="primary"
              size="small"
              :icon="Edit"
              circle
              @click="openEditDialog"
            />
          </el-tooltip>
        </div>
      </div>
      <h4 v-else>⚙️ 参数配置</h4>
    </div>

    <div class="scroll-container">
      <div v-if="!currentAgent" class="empty-state">
        <p>请先选择智能体</p>
      </div>

      <div v-else class="parameters-form">
        <!-- 模型选择 -->
        <div class="param-group">
          <label class="param-label">
            <span>模型</span>
          </label>
          <div class="model-selector-row">
            <LlmModelSelector
              :clearable="false"
              v-model="selectedModelCombo"
              class="model-selector"
              :capabilities="{ embedding: false, rerank: false }"
            />
            <el-tooltip
              content="编辑模型配置"
              placement="top"
              :show-after="500"
            >
              <el-button
                :icon="Setting"
                size="small"
                :disabled="!currentModel"
                @click="openModelEditDialog"
                class="model-edit-btn"
              />
            </el-tooltip>
          </div>
        </div>

        <!-- 预设消息分组 -->
        <ConfigSection
          :title="
            presetPinnedAgentId && presetPinnedAgentId !== currentAgentId
              ? `预设消息 · ${presetAgent?.displayName || presetAgent?.name || '已打开的 Agent'}`
              : '预设消息'
          "
          :icon="ChatLineRound"
          v-model:expanded="presetMessagesExpanded"
        >
          <div class="preset-messages-compact">
            <AgentPresetEditor
              :model-value="presetMessages"
              :save-preset-messages="savePresetMessages"
              @editing="presetPinnedAgentId = $event ? currentAgentId : null"
              :compact="true"
              :save-preset-message="savePresetMessage"
              :agent="presetAgent"
              height="400px"
            />
          </div>
        </ConfigSection>

        <!-- 模型参数 - 使用独立组件 -->
        <ModelParametersEditor
          :key="currentAgent.id"
          :model-value="modelParameters"
          @update:model-value="editParameters"
          :provider-type="currentProviderType"
          :model-id="currentAgent.modelId"
          :capabilities="currentModel?.capabilities"
          :token-limits="currentModel?.tokenLimits"
          :supported-features="currentModel?.supportedFeatures"
          :context-length-limit="contextLengthLimit"
          :external-stats="chatStore.contextStats"
          :request-usage="chatStore.requestUsage"
          :usage-display="{
            window: usageWindow,
            simple: settings.uiPreferences.simplifyContextUsage !== false,
          }"
          :external-stats-error="chatStore.contextStatsError"
          :external-stats-loading="chatStore.isLoadingContextStats"
          @retry-context-stats="chatStore.refreshContextStats('retry')"
        />
      </div>
    </div>

    <!-- 编辑智能体弹窗 -->
    <EditAgentDialog
      v-model:visible="showEditDialog"
      mode="edit"
      :agent="editingAgent"
      sync-to-chat
      :save-agent="handleSaveEdit"
    />

    <!-- 模型编辑弹窗 -->
    <ModelEditDialog
      :visible="showModelEditDialog"
      @update:visible="showModelEditDialog = $event"
      :model="modelEditTarget?.model ?? null"
      :is-editing="true"
      :save-model="handleSaveModelEdit"
    />
  </div>
</template>

<style scoped>
.parameters-sidebar-content {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

.section-header {
  display: flex;
  align-items: center;
  padding: 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  background: var(--container-bg);
  flex-shrink: 0;
  position: sticky;
  top: 0;
  z-index: 10;
}

.scroll-container {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
}

.section-header h4 {
  margin: 0;
  font-size: 16px;
  color: var(--text-color);
  font-weight: 600;
}

.agent-header {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
}

.agent-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.agent-header h4 {
  margin: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.agent-description {
  margin: 0;
  font-size: 12px;
  color: var(--text-color-light);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  text-overflow: ellipsis;
}

.agent-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.agent-icon {
  flex-shrink: 0;
}

.empty-state {
  text-align: center;
  padding: 40px 20px;
  color: var(--text-color-light);
}

.empty-state p {
  margin: 0;
}

.parameters-form {
  padding: 16px;
}

.param-group {
  margin-bottom: 24px;
}

.param-label {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-color);
}

.model-selector-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.model-selector {
  flex: 1;
  min-width: 0;
}

.model-edit-btn {
  flex-shrink: 0;
}

.override-badge {
  display: inline-block;
  margin-left: 6px;
  padding: 2px 6px;
  font-size: 10px;
  font-weight: normal;
  background-color: var(--primary-color);
  color: white;
  border-radius: 3px;
}

.param-value {
  font-family: "Consolas", "Monaco", monospace;
  color: var(--primary-color);
}

.param-slider {
  width: 100%;
  height: 6px;
  border-radius: 3px;
  outline: none;
  -webkit-appearance: none;
  appearance: none;
  background: var(--container-bg);
  border: var(--border-width) solid var(--border-color);
}

.param-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--primary-color);
  cursor: pointer;
  transition: all 0.2s;
}

.param-slider::-webkit-slider-thumb:hover {
  transform: scale(1.2);
}

.param-slider::-moz-range-thumb {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--primary-color);
  cursor: pointer;
  border: none;
  transition: all 0.2s;
}

.param-slider::-moz-range-thumb:hover {
  transform: scale(1.2);
}

.param-desc {
  margin-top: 6px;
  font-size: 11px;
  color: var(--text-color-light);
  line-height: 1.4;
}

.param-textarea {
  width: 100%;
  padding: 10px;
  font-size: 13px;
  line-height: 1.5;
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  background-color: var(--container-bg);
  color: var(--text-color);
  resize: vertical;
  font-family: inherit;
  transition: border-color 0.2s;
}

.param-textarea:focus {
  outline: none;
  border-color: var(--primary-color);
}

.param-textarea::placeholder {
  color: var(--text-color-light);
}

.preset-buttons {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

/* 滚动条样式 */
.scroll-container::-webkit-scrollbar {
  width: 6px;
}

.scroll-container::-webkit-scrollbar-track {
  background: transparent;
}

.scroll-container::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb-color);
  border-radius: 3px;
}

.scroll-container::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover-color);
}

/* 预设消息紧凑版容器 */
.preset-messages-compact {
  margin-top: 8px;
  border: 1px solid var(--border-color-light);
  border-radius: 6px;
  overflow: hidden;
  background: var(--container-bg);
  /* 高度由组件自身 height prop 控制，这里只需要容器样式 */
}
</style>
