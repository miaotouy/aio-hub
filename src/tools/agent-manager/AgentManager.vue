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
  computed,
  reactive,
  ref,
  onMounted,
  defineAsyncComponent,
  watch,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAgentStore } from "./stores/agentStore";
import { useToolsStore } from "@/stores/tools";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { customMessage } from "@/utils/customMessage";
import AgentLobbyOptions from "./components/lobby/AgentLobbyOptions.vue";
import AgentLobby from "./components/lobby/AgentLobby.vue";
import AgentTransferMenu from "./components/management/AgentTransferMenu.vue";
import AgentUpgradeDialog from "./components/management/AgentUpgradeDialog.vue";
import EditAgentDialog from "./components/management/EditAgentDialog.vue";
import { useAgentManagementActions } from "./composables/useAgentManagementActions";
import AgentTemplateLibrary from "./components/management/AgentTemplateLibrary.vue";
import { presetEditorData } from "./services/presetUpdates";
import { chatModels } from "@/composables/chatModels";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import {
  AgentCategoryLabels,
  type AgentEditData,
  type AgentPreset,
  type ChatAgent,
} from "@/shared/agents/types";
import { FilePlus2, Plus, Search } from "lucide-vue-next";

import { useAgentPresetUpdates } from "@/tools/agent-manager/composables/useAgentPresetUpdates";
const AgentPresetUpdatesDialog = defineAsyncComponent(
  () =>
    import("@/tools/agent-manager/components/management/AgentPresetUpdatesDialog.vue")
);
const { updates: presetUpdates } = useAgentPresetUpdates();
const agentStore = useAgentStore();
const toolsStore = useToolsStore();
const router = useRouter();

const lobby = ref<InstanceType<typeof AgentLobby>>();

// 弹窗控制
const editDialogVisible = ref(false);
const editDialogMode = ref<"create" | "edit">("create");
const selectedAgentForEdit = ref<ChatAgent | null>(null);

// 发起对话
const handleStartChat = async (agent: ChatAgent) => {
  const { requestChatAgent } = useLlmChatUiState();
  requestChatAgent(agent.id);
  toolsStore.openTool("/llm-chat");
  router.push("/llm-chat");
  customMessage.success(`已切换到智能体: ${agent.displayName || agent.name}`);
};

// 顶栏筛选随页签切换，各页保留自己的条件。
const page = ref<"我的智能体" | "模板库">("我的智能体");
const isLobby = computed(() => page.value === "我的智能体");
const library = ref<InstanceType<typeof AgentTemplateLibrary>>();
const preparing = computed(() => !isLobby.value && library.value?.preparing);
const agentFilters = reactive({ query: "", category: "" });
const templateFilters = reactive({ query: "", category: "" });
const filters = computed(() =>
  isLobby.value ? agentFilters : templateFilters
);
const categories = computed(() => {
  if (!isLobby.value) return library.value?.allCategories ?? [];
  const values = agentStore.sortedAgents.flatMap((a) =>
    a.category ? [a.category] : []
  );
  return [...new Set(values)];
});
function clearAgentFilters() {
  agentFilters.query = "";
  agentFilters.category = "";
}

// 新建智能体
const initialData = ref<Partial<AgentEditData> | null>(null);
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
    clearAgentFilters();
    page.value = "我的智能体";
  }
  customMessage.success(`智能体 "${data.name}" 创建成功`);
};

const managerRef = ref<HTMLElement>();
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
  <div
    ref="managerRef"
    class="agent-manager-wrapper"
    data-testid="agent-manager"
  >
    <div class="agent-manager-container">
      <header class="manager-header">
        <div class="header-main">
          <el-segmented
            v-model="page"
            :options="[
              {
                label: `我的智能体 ${agentStore.agents.length}`,
                value: '我的智能体',
              },
              { label: '模板库', value: '模板库' },
            ]"
            aria-label="大厅视图"
          />
          <el-button
            v-if="isLobby"
            class="template-updates"
            @click="templateTargetId = ''"
            data-testid="agent-template-updates"
          >
            模板更新{{ presetUpdates.size ? ` (${presetUpdates.size})` : "" }}
          </el-button>
          <div class="header-actions">
            <AgentTransferMenu
              ref="transferMenu"
              :drop-target="managerRef"
              :drop-disabled="
                editDialogVisible ||
                upgradeDialogVisible ||
                templateTargetId !== undefined ||
                preparing
              "
              label="导入 / 导出"
              show-arrow
            />
            <el-button
              class="primary-action"
              type="primary"
              :icon="isLobby ? Plus : FilePlus2"
              :data-testid="
                isLobby ? 'agent-manager-create' : 'agent-create-blank'
              "
              :disabled="preparing"
              @click="isLobby ? (page = '模板库') : openPresetEditor(null)"
              >{{ isLobby ? "新建智能体" : "从空白创建" }}</el-button
            >
          </div>
        </div>
        <div :key="page" class="header-filters">
          <el-input
            v-model="filters.query"
            :prefix-icon="Search"
            :placeholder="
              isLobby ? '搜索名称、描述或版本' : '搜索模板名称、描述或标签'
            "
            :aria-label="isLobby ? '搜索智能体' : '搜索模板'"
            :data-testid="isLobby ? 'agent-manager-search' : undefined"
            :disabled="preparing"
            clearable
          />
          <el-select
            v-model="filters.category"
            placeholder="全部分类"
            value-on-clear=""
            :aria-label="isLobby ? '智能体分类' : '模板分类'"
            :disabled="preparing"
            clearable
          >
            <el-option
              v-for="cat in categories"
              :key="cat"
              :value="cat"
              :label="AgentCategoryLabels[cat] || cat"
            />
          </el-select>
          <AgentLobbyOptions v-if="isLobby" @organize="lobby?.organize()" />
        </div>
      </header>

      <AgentTemplateLibrary
        v-if="!isLobby"
        ref="library"
        v-model:query="templateFilters.query"
        v-model:category="templateFilters.category"
        external-toolbar
        class="template-page"
        @select="createFromTemplate"
      />
      <AgentLobby
        v-show="isLobby"
        ref="lobby"
        :query="agentFilters.query"
        :category="agentFilters.category"
        @clear-filters="clearAgentFilters"
        :agents="agentStore.sortedAgents"
        :loaded="ready"
        :updates="presetUpdates"
        :refreshing="refreshingAgentIds"
        @create="page = '模板库'"
        @action="handleAgentAction"
        @chat="handleStartChat"
      />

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
  position: relative;
  height: 100%;
  box-sizing: border-box;
  overflow: hidden;
}

.agent-manager-container {
  container: manager / inline-size;
  padding: 16px clamp(12px, 2vw, 24px) 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

.manager-header {
  flex: none;
  display: grid;
  gap: 12px;
  padding: 12px;
  margin-bottom: 12px;
  background: var(--container-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 12px;
}
.header-main {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 8px;
}
.template-updates,
.header-actions {
  justify-self: end;
}
.header-actions {
  grid-column: 3;
  display: flex;
  align-items: center;
  gap: 8px;
}
.primary-action {
  width: 130px;
}
.header-filters {
  display: grid;
  align-items: center;
  /* 两页为右侧操作预留相同列宽。 */
  grid-template-columns: minmax(0, 420px) 132px minmax(368px, 1fr);
  gap: 8px;
}
.header-filters :deep(input) {
  text-overflow: ellipsis;
}
.template-page {
  flex: 1;
  padding-bottom: 18px;
}
@container manager (width < 760px) {
  .header-filters {
    grid-template-columns: minmax(0, 420px) 132px minmax(36px, 1fr);
  }
}
@container manager (width < 620px) {
  .header-main {
    grid-template-columns: auto 1fr;
    row-gap: 12px;
  }
  .header-actions {
    grid-column: 1 / -1;
  }
  .header-filters {
    grid-template-columns: minmax(0, 420px) 110px minmax(36px, 1fr);
  }
}
</style>
