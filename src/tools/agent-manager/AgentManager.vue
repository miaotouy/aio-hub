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
import { ref, computed, onMounted, defineAsyncComponent, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAgentStore } from "./stores/agentStore";
import { useToolsStore } from "@/stores/tools";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";
import { customMessage } from "@/utils/customMessage";
import Avatar from "@/components/common/Avatar.vue";
import AgentActionMenuItems from "./components/management/AgentActionMenuItems.vue";
import AgentTransferMenu from "./components/management/AgentTransferMenu.vue";
import AgentUpgradeDialog from "./components/management/AgentUpgradeDialog.vue";
import EditAgentDialog from "./components/management/EditAgentDialog.vue";
import {
  useAgentManagementActions,
  type AgentManagementAction,
} from "./composables/useAgentManagementActions";
import AgentTemplateLibrary from "./components/management/AgentTemplateLibrary.vue";
import { presetEditorData } from "./services/presetUpdates";
import { chatModels } from "@/composables/chatModels";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import type {
  AgentEditData,
  AgentPreset,
  ChatAgent,
} from "../../shared/agents/types";
import { AgentCategoryLabels } from "../../shared/agents/types";
import { Plus, Search, MessageSquare, Edit, Ellipsis } from "lucide-vue-next";

import { useAgentPresetUpdates } from "@/tools/agent-manager/composables/useAgentPresetUpdates";
const AgentPresetUpdatesDialog = defineAsyncComponent(
  () =>
    import("@/tools/agent-manager/components/management/AgentPresetUpdatesDialog.vue")
);
const { updates: presetUpdates } = useAgentPresetUpdates();
const agentStore = useAgentStore();
const toolsStore = useToolsStore();
const router = useRouter();

// 搜索与过滤状态
const searchQuery = ref("");
const selectedCategory = ref("");

// 弹窗控制
const editDialogVisible = ref(false);
const editDialogMode = ref<"create" | "edit">("create");
const selectedAgentForEdit = ref<ChatAgent | null>(null);

// 过滤后的智能体列表
const filteredAgents = computed(() => {
  return agentStore.sortedAgents.filter((agent) => {
    const matchesSearch =
      agent.name.toLowerCase().includes(searchQuery.value.toLowerCase()) ||
      (agent.displayName &&
        agent.displayName
          .toLowerCase()
          .includes(searchQuery.value.toLowerCase())) ||
      (agent.description &&
        agent.description
          .toLowerCase()
          .includes(searchQuery.value.toLowerCase()));

    const matchesCategory =
      !selectedCategory.value || agent.category === selectedCategory.value;

    return matchesSearch && matchesCategory;
  });
});

// 所有可用的分类
const categories = computed(() => {
  const set = new Set<string>();
  agentStore.agents.forEach((agent) => {
    if (agent.category) {
      set.add(agent.category);
    }
  });
  return Array.from(set);
});

// 发起对话
const handleStartChat = async (agent: ChatAgent) => {
  const { requestChatAgent } = useLlmChatUiState();
  requestChatAgent(agent.id);
  toolsStore.openTool("/llm-chat");
  router.push("/llm-chat");
  customMessage.success(`已切换到智能体: ${agent.displayName || agent.name}`);
};

// 新建智能体
const initialData = ref<Partial<AgentEditData> | null>(null);
const page = ref<"我的智能体" | "模板库">("我的智能体");
const { enabledProfiles } = useLlmProfiles();
const { settings } = useChatSettings();
function createFromTemplate(preset: AgentPreset) {
  const models = chatModels(enabledProfiles.value);
  const preferred = settings.value.modelPreferences.defaultModel;
  const selected = models.find((m) => m.model.id === preferred) ?? models[0];
  openPresetEditor(
    presetEditorData(
      preset,
      selected?.profile.id ?? "",
      selected?.model.id ?? ""
    )
  );
}
const openPresetEditor = (data: Partial<AgentEditData> | null) => {
  initialData.value = data;
  editDialogMode.value = "create";
  selectedAgentForEdit.value = null;
  editDialogVisible.value = true;
};

// 编辑智能体
const handleEditAgent = async (agent: ChatAgent) => {
  const fullAgent = await agentStore.loadAgentDetails(agent.id);
  if (fullAgent) {
    initialData.value = null;
    editDialogMode.value = "edit";
    selectedAgentForEdit.value = fullAgent;
    editDialogVisible.value = true;
  }
};

const handleSaveAgent = async (
  data: AgentEditData,
  options: { silent?: boolean; agentId?: string } = {}
) => {
  if (editDialogMode.value === "edit") {
    const agentId = options.agentId || selectedAgentForEdit.value?.id;
    if (!agentId) return;
    await agentStore.saveAgentFromEditor(data, agentId);
    if (!options.silent) customMessage.success("智能体已更新");
    return;
  }

  const agentId = await agentStore.saveAgentFromEditor(
    data,
    options.agentId || `agent-${crypto.randomUUID()}`,
    true
  );
  await agentStore.ensurePresetAssetsImported(agentId);
  if (page.value === "模板库") {
    searchQuery.value = "";
    selectedCategory.value = "";
    page.value = "我的智能体";
  }
  customMessage.success(`智能体 "${data.name}" 创建成功`);
};

const transferMenu = ref<InstanceType<typeof AgentTransferMenu>>();
const {
  handleAgentAction,
  refreshingAgentIds,
  templateTargetId,
  upgradeAgent,
  upgradeDialogVisible,
} = useAgentManagementActions({
  edit: handleEditAgent,
  exportAgent: (agent) => transferMenu.value?.openExport([agent.id]),
});

const route = useRoute();
const ready = ref(false);
onMounted(async () => {
  if (!agentStore.agents.length) await agentStore.loadAgents();
  ready.value = true;
});
watch(
  () =>
    ready.value &&
    route.path === "/agent-manager" &&
    route.query.view === "template-updates",
  (open) => {
    if (!open) return;
    templateTargetId.value = "";
    void router.replace({
      path: route.path,
      query: { ...route.query, view: undefined },
    });
  }
);
</script>

<template>
  <div class="agent-manager-wrapper" data-testid="agent-manager">
    <div class="agent-manager-container">
      <!-- 头部操作区 -->
      <div class="manager-header">
        <div class="header-title">
          <h2>智能体大厅</h2>
          <el-segmented
            v-model="page"
            :options="['我的智能体', '模板库']"
            aria-label="大厅视图"
          />
        </div>
        <div class="header-actions">
          <el-button
            v-if="page === '我的智能体'"
            type="primary"
            :icon="Plus"
            data-testid="agent-manager-create"
            @click="page = '模板库'"
          >
            新建智能体
          </el-button>
          <AgentTransferMenu
            ref="transferMenu"
            label="导入 / 导出"
            show-arrow
          />
        </div>
      </div>

      <AgentTemplateLibrary
        v-if="page === '模板库'"
        class="template-page"
        @select="createFromTemplate"
        @blank="openPresetEditor(null)"
      />
      <!-- 搜索与过滤栏 -->
      <div v-show="page === '我的智能体'" class="filter-bar">
        <el-input
          v-model="searchQuery"
          placeholder="搜索智能体名称、描述..."
          :prefix-icon="Search"
          clearable
          class="search-input"
          data-testid="agent-manager-search"
        />
        <el-select
          v-model="selectedCategory"
          placeholder="全部分类"
          clearable
          class="category-select"
        >
          <el-option
            v-for="cat in categories"
            :key="cat"
            :label="
              AgentCategoryLabels[cat as keyof typeof AgentCategoryLabels] ||
              cat
            "
            :value="cat"
          />
        </el-select>
        <el-button
          @click="templateTargetId = ''"
          data-testid="agent-template-updates"
        >
          模板更新{{ presetUpdates.size ? ` (${presetUpdates.size})` : "" }}
        </el-button>
      </div>

      <!-- 智能体网格列表 -->
      <div v-show="page === '我的智能体'" class="agent-list">
        <div v-if="filteredAgents.length > 0" class="agent-grid">
          <div
            v-for="agent in filteredAgents"
            :key="agent.id"
            class="agent-card"
            data-testid="agent-manager-card"
            :data-agent-id="agent.id"
          >
            <div class="card-body">
              <div class="agent-avatar-wrapper">
                <Avatar
                  :src="resolveAgentAvatarPath(agent) || ''"
                  :alt="agent.displayName || agent.name"
                  :size="52"
                />
              </div>
              <div class="agent-info">
                <h3 class="agent-name" :title="agent.displayName || agent.name">
                  {{ agent.displayName || agent.name }}
                </h3>
                <div class="agent-meta">
                  <span
                    v-if="agent.agentVersion?.trim()"
                    class="agent-version"
                    :title="`配置版本 ${agent.agentVersion.trim()}`"
                  >
                    版本 {{ agent.agentVersion.trim() }}
                  </span>
                  <el-button
                    v-if="presetUpdates.has(agent.id)"
                    text
                    type="primary"
                    size="small"
                    @click="handleAgentAction('templates', agent)"
                  >
                    模板有更新
                  </el-button>
                  <span v-if="agent.category" class="agent-category-tag">
                    {{ AgentCategoryLabels[agent.category] || agent.category }}
                  </span>
                </div>
                <p v-if="agent.description?.trim()" class="agent-desc">
                  {{ agent.description }}
                </p>
              </div>
            </div>
            <div class="card-footer">
              <el-button
                type="primary"
                size="small"
                :icon="MessageSquare"
                @click="handleStartChat(agent)"
              >
                开聊
              </el-button>
              <div class="footer-right-actions">
                <el-tooltip content="编辑" placement="top" :show-after="500">
                  <el-button
                    link
                    :icon="Edit"
                    data-testid="agent-manager-edit"
                    aria-label="编辑"
                    @click="handleAgentAction('edit', agent)"
                  />
                </el-tooltip>
                <el-dropdown
                  :persistent="false"
                  trigger="click"
                  @command="
                    (action: AgentManagementAction) =>
                      handleAgentAction(action, agent)
                  "
                >
                  <el-button
                    link
                    :icon="Ellipsis"
                    :aria-label="`${agent.displayName || agent.name}的更多操作`"
                  />
                  <template #dropdown>
                    <AgentActionMenuItems
                      :refreshing="refreshingAgentIds.has(agent.id)"
                      :has-update="presetUpdates.has(agent.id)"
                    />
                  </template>
                </el-dropdown>
              </div>
            </div>
          </div>
        </div>

        <!-- 空状态 -->
        <div v-else class="empty-state">
          <el-empty description="没有找到匹配的智能体">
            <el-button type="primary" @click="page = '模板库'">
              立即创建一个
            </el-button>
          </el-empty>
        </div>
      </div>

      <!-- 编辑/新建弹窗 -->
      <EditAgentDialog
        v-model:visible="editDialogVisible"
        :mode="editDialogMode"
        :agent="selectedAgentForEdit"
        :initial-data="initialData"
        :save-agent="handleSaveAgent"
      />
      <AgentPresetUpdatesDialog
        v-if="templateTargetId !== undefined"
        :target-id="templateTargetId"
        @close="templateTargetId = undefined"
        @create="openPresetEditor"
      />
      <AgentUpgradeDialog
        v-if="upgradeDialogVisible && upgradeAgent"
        v-model:visible="upgradeDialogVisible"
        :agent="upgradeAgent"
      />
    </div>
  </div>
</template>

<style scoped>
.agent-manager-wrapper {
  height: 100%;
  box-sizing: border-box;
  overflow: hidden;
}

.agent-manager-container {
  padding: 24px 24px 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

.manager-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 24px;
}

.header-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
}

.header-title h2 {
  margin: 0;
  font-size: 24px;
  color: var(--el-text-color-primary);
}

.template-page {
  flex: 1;
  padding-bottom: 18px;
}

.header-actions {
  display: flex;
  gap: 8px;
}

.filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-bottom: 24px;
}

.search-input {
  max-width: 320px;
}

.category-select {
  width: 160px;
}

.agent-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  scrollbar-color: var(--scrollbar-thumb-color) transparent;
  padding: 2px 8px 18px 0;
}

.agent-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
  gap: 12px;
}

.agent-card {
  background-color: var(--card-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 12px;
  overflow: hidden;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.agent-card:hover {
  border-color: var(--el-color-primary);
}

.card-body {
  padding: 14px 14px 8px;
  display: flex;
  gap: 12px;
}

.agent-avatar-wrapper {
  flex-shrink: 0;
}

.agent-info {
  flex-grow: 1;
  min-width: 0;
}

.agent-name {
  margin: 0;
  line-height: 22px;
  font-size: 16px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agent-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 20px;
  margin: 2px 0 4px;
}

.agent-version {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--el-text-color-secondary);
}

.agent-category-tag {
  flex-shrink: 0;
  padding: 1px 6px;
  font-size: 11px;
  border-radius: 4px;
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.1)
  );
  color: var(--el-color-primary);
}

.agent-desc {
  margin: 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
  line-height: 1.5;
  display: -webkit-box;
  line-clamp: 2;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.card-footer {
  padding: 6px 14px 10px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.footer-right-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.footer-right-actions :deep(.el-button) {
  min-width: 24px;
  min-height: 24px;
}

.empty-state {
  padding: 60px 0;
}
</style>
