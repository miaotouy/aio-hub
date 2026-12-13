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

import { computed, ref, watch, onMounted, defineAsyncComponent } from "vue";
import { useMeasuredVirtualizer } from "@/composables/useMeasuredVirtualizer";
import { invoke } from "@/platform/native/core";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useRoute, useRouter } from "vue-router";
import { ElMessageBox } from "element-plus";
import { chatModels } from "@/composables/chatModels";
import { channelLocation } from "@/tools/channel-manager/navigation";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";
import {
  useLlmSearch,
  type MatchDetail,
  type SearchMatchMode,
} from "../../composables/chat/useLlmSearch";
import { useFileDrop } from "@/composables/useFileDrop";
import {
  Plus,
  Refresh,
  Search,
  Download,
  Loading,
} from "@element-plus/icons-vue";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { ChatAgent, AgentEditData } from "@/shared/agents/types";
import type { AgentPreset } from "@/shared/agents/types";
import { AgentCategory, AgentCategoryLabels } from "@/shared/agents/types";
import AgentListItem from "./AgentListItem.vue";
import AgentTransferMenu from "@/tools/agent-manager/components/management/AgentTransferMenu.vue";
import { useAgentManagementActions } from "@/tools/agent-manager/composables/useAgentManagementActions";

// 创建模块错误处理器
const errorHandler = createModuleErrorHandler("llm-chat/AgentsSidebar");

console.log("[AgentsSidebar] Setup started");

const CreateAgentDialog = defineAsyncComponent(
  () =>
    import("@/tools/agent-manager/components/management/CreateAgentDialog.vue")
);
const EditAgentDialog = defineAsyncComponent(
  () =>
    import("@/tools/agent-manager/components/management/EditAgentDialog.vue")
);
const AgentUpgradeDialog = defineAsyncComponent(
  () =>
    import("@/tools/agent-manager/components/management/AgentUpgradeDialog.vue")
);

const agentStore = useAgentStore();

// 使用持久化的UI状态
const { agentSortBy, currentAgentId, selectAgent } = useLlmChatUiState();

// 后端搜索功能
const {
  isSearching,
  showLoadingIndicator,
  agentResults,
  matchMode,
  search,
  clearSearch,
} = useLlmSearch({
  debounceMs: 300,
  scope: "agent",
});

// 搜索模式配置
const matchModeOptions: {
  value: SearchMatchMode;
  label: string;
  desc: string;
}[] = [
  { value: "exact", label: "精确", desc: "完整短语匹配" },
  { value: "and", label: "全部", desc: "所有关键词都须出现" },
  { value: "or", label: "任一", desc: "任一关键词出现即可" },
];

const currentModeLabel = computed(
  () =>
    matchModeOptions.find((o) => o.value === matchMode.value)?.label ?? "精确"
);

// 切换搜索模式
const handleMatchModeChange = (mode: SearchMatchMode) => {
  matchMode.value = mode;
  // 如果当前有搜索词，重新触发搜索
  if (searchQuery.value.trim().length >= 2) {
    search(searchQuery.value.trim());
  }
};

// 搜索和筛选状态
const searchQuery = ref("");
const selectedCategory = ref("all");
const isRefreshingAgents = ref(false);

// 搜索结果 ID 到匹配详情的映射
const searchMatchesMap = computed(() => {
  const map = new Map<string, MatchDetail[]>();
  for (const result of agentResults.value) {
    map.set(result.id, result.matches);
  }
  return map;
});

// 是否处于搜索模式（有搜索词且长度>=2）
const isInSearchMode = computed(() => searchQuery.value.trim().length >= 2);

// 监听搜索词变化
watch(searchQuery, (newQuery) => {
  const trimmed = newQuery.trim();
  if (trimmed.length >= 2) {
    search(trimmed);
  } else {
    clearSearch();
  }
});

// 获取所有唯一的分类
const allCategories = computed(() => {
  const categories = new Set<string>();
  agentStore.agents.forEach((agent) => {
    if (agent.category) {
      categories.add(agent.category);
    }
  });
  // 转换为 { value, label } 数组并排序
  return Array.from(categories)
    .sort()
    .map((cat) => ({
      value: cat,
      label: AgentCategoryLabels[cat as AgentCategory] || cat, // 如果不是标准枚举，回退到原始值
    }));
});

const handleRefreshAgents = async () => {
  if (isRefreshingAgents.value) return;

  isRefreshingAgents.value = true;
  try {
    const loaded = await agentStore.loadAgents();

    if (
      selectedCategory.value !== "all" &&
      !allCategories.value.some(
        (category) => category.value === selectedCategory.value
      )
    ) {
      selectedCategory.value = "all";
    }
    if (isInSearchMode.value) {
      search(searchQuery.value.trim());
    }
    if (!loaded) {
      customMessage.error("刷新未完成，请检查智能体配置文件后重试");
    }
  } catch (error) {
    errorHandler.error(error, "刷新智能体列表失败");
  } finally {
    isRefreshingAgents.value = false;
  }
};

// 过滤和排序后的智能体列表（非搜索模式）
const filteredAndSortedAgents = computed(() => {
  const start = performance.now();
  let agents = [...agentStore.agents];

  // 0. 子智能体可见性过滤：仅作为子智能体使用的专项节点不进入主聊天角色列表
  agents = agents.filter(
    (agent) => agent.subAgentConfig?.onlySubVisible !== true
  );

  // 1. 分类过滤
  if (selectedCategory.value !== "all") {
    agents = agents.filter(
      (agent) => agent.category === selectedCategory.value
    );
  }

  // 2. 本地搜索过滤（始终生效，作为后端搜索的补充或过渡）
  if (searchQuery.value.trim()) {
    const query = searchQuery.value.toLowerCase().trim();
    agents = agents.filter((agent) => {
      return (
        agent.name.toLowerCase().includes(query) ||
        (agent.displayName &&
          agent.displayName.toLowerCase().includes(query)) ||
        (agent.description &&
          agent.description.toLowerCase().includes(query)) ||
        (agent.icon && agent.icon.toLowerCase().includes(query)) ||
        (agent.category &&
          (agent.category.toLowerCase().includes(query) ||
            (AgentCategoryLabels[agent.category as AgentCategory] || "")
              .toLowerCase()
              .includes(query))) ||
        (agent.tags &&
          agent.tags.some((tag) => tag.toLowerCase().includes(query)))
      );
    });
  }

  // 3. 排序
  agents.sort((a, b) => {
    switch (agentSortBy.value) {
      case "lastUsed":
        const aTime = a.lastUsedAt ? new Date(a.lastUsedAt).getTime() : 0;
        const bTime = b.lastUsedAt ? new Date(b.lastUsedAt).getTime() : 0;
        return bTime - aTime;
      case "name":
        const nameA = a.displayName || a.name;
        const nameB = b.displayName || b.name;
        return nameA.localeCompare(nameB, undefined, {
          sensitivity: "base",
          numeric: true,
        });
      case "createdAt":
        const aCreated = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const bCreated = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return bCreated - aCreated;
      default:
        return 0;
    }
  });

  const end = performance.now();
  console.log(
    `[AgentsSidebar] filteredAndSortedAgents calculation took ${(end - start).toFixed(2)}ms for ${agents.length} agents`
  );
  return agents;
});

// 搜索模式下的智能体列表（基于后端搜索结果）
const searchResultAgents = computed(() => {
  if (!isInSearchMode.value) return [];

  // 根据后端返回的搜索结果顺序获取 agent 对象
  const agents: ChatAgent[] = [];
  for (const result of agentResults.value) {
    const agent = agentStore.getAgentById(result.id);
    if (agent) {
      // 仅作为子智能体可见的专项节点不进入主聊天角色列表
      if (agent.subAgentConfig?.onlySubVisible === true) continue;
      // 如果有分类筛选，也需要应用
      if (
        selectedCategory.value === "all" ||
        agent.category === selectedCategory.value
      ) {
        agents.push(agent);
      }
    }
  }
  return agents;
});

// 最终显示的智能体列表
const displayAgents = computed(() => {
  // 如果处于搜索模式
  if (isInSearchMode.value) {
    // 1. 如果有后端搜索结果，优先显示
    if (searchResultAgents.value.length > 0) {
      return searchResultAgents.value;
    }
    // 2. 如果正在搜索中（后端结果尚未返回），显示前端过滤结果作为过渡
    if (isSearching.value) {
      return filteredAndSortedAgents.value;
    }
    // 3. 搜索完成且无结果，返回空数组
    return [];
  }

  // 非搜索模式，显示常规过滤列表
  return filteredAndSortedAgents.value;
});

// 获取某个 agent 的匹配详情
const getAgentMatches = (agentId: string): MatchDetail[] | undefined => {
  if (!isInSearchMode.value) return undefined;
  const matches = searchMatchesMap.value.get(agentId);
  if (!matches) return undefined;
  // 过滤掉名称显示，因为名称已经显示在列表项中了
  return matches.filter((m) => m.field !== "name" && m.field !== "displayName");
};

// 虚拟滚动
const sidebarRef = ref<HTMLElement>();
const parentRef = ref<HTMLElement | null>(null);

// 拖拽导入支持
const { isDraggingOver } = useFileDrop({
  element: sidebarRef,
  fileOnly: true,
  multiple: true,
  accept: [".zip", ".json", ".yaml", ".yml", ".png"],
  onDrop: async (paths) => {
    if (paths.length === 0) return;

    try {
      const files: File[] = [];
      for (const path of paths) {
        const contents = await invoke<number[]>("read_file_binary", { path });
        const name = path.split(/[/\\]/).pop() || "file";
        files.push(new File([new Uint8Array(contents)], name));
      }
      await transferMenu.value?.importFiles(files);
    } catch (error) {
      errorHandler.error(error, "读取拖放文件失败");
    }
  },
  onFiles: async (files) => {
    await transferMenu.value?.importFiles(files);
  },
});

const virtualizer = useMeasuredVirtualizer(displayAgents, {
  getItemKey: (agent) => agent.id,
  getScrollElement: () => parentRef.value,
  estimateSize: () => 65,
  overscan: 10,
});

const virtualItems = computed(() => virtualizer.value.getVirtualItems());
const totalSize = computed(() => virtualizer.value.getTotalSize());

onMounted(() => {
  console.log("[AgentsSidebar] Mounted");
});

// 判断智能体是否被选中
const isAgentSelected = (agentId: string) => {
  return agentId === currentAgentId.value;
};

// 对话框状态
const createDialogVisible = ref(false); // 创建选择对话框
const editDialogVisible = ref(false); // 编辑/创建对话框
const editDialogMode = ref<"create" | "edit">("create");
const editingAgent = ref<ChatAgent | null>(null);
const editDialogInitialData = ref<any>(null);

// 打开创建智能体选择对话框
const handleOpenCreateDialog = () => {
  createDialogVisible.value = true;
};

const route = useRoute();
const router = useRouter();
const { enabledProfiles } = useLlmProfiles();
let pendingCreation: { preset?: AgentPreset } | undefined;
async function createWithModel(preset?: AgentPreset) {
  const selection = chatModels(enabledProfiles.value)[0];
  if (!selection) {
    if (route.path !== "/llm-chat")
      return customMessage.info("请在主窗口添加对话模型");
    const confirmed = await ElMessageBox.confirm(
      "添加对话模型后，可以继续创建这个智能体。",
      "需要对话模型",
      {
        lockScroll: false,
        confirmButtonText: "配置渠道",
        cancelButtonText: "取消",
      }
    ).then(
      () => true,
      () => false
    );
    if (confirmed) {
      pendingCreation = { preset };
      await router.push(
        channelLocation("llm-service", {
          from: "agent",
          setup: enabledProfiles.value.length ? "channels" : "preset",
        })
      );
    }
    return;
  }
  const { profile: defaultProfile, model: defaultModel } = selection;
  if (preset) {
    preparePreset(preset, defaultProfile.id, defaultModel.id);
    return;
  }
  editDialogMode.value = "create";
  editingAgent.value = null;
  editDialogInitialData.value = {
    name: "",
    description: "",
    icon: "",
    profileId: defaultProfile.id,
    modelId: defaultModel.id,
    presetMessages: [
      {
        id: `preset-system-${Date.now()}`,
        parentId: null,
        childrenIds: [],
        content: "## 核心定位\n友好且乐于助人的 AI 助手。",
        role: "system",
        status: "complete",
        isEnabled: true,
        timestamp: new Date().toISOString(),
      },
    ],
    maxTokens: DEFAULT_MAX_OUTPUT_TOKENS,
  };

  editDialogVisible.value = true;
}

watch(
  () => route.fullPath,
  () => {
    if (route.path !== "/llm-chat" || !pendingCreation) return;
    const pending = pendingCreation;
    pendingCreation = undefined;
    if (route.query.resumeAgent === "1") {
      void router.replace({ path: route.path });
      void createWithModel(pending.preset);
    }
  }
);
function preparePreset(
  preset: AgentPreset,
  profileId: string,
  modelId: string
) {
  editDialogMode.value = "create";
  editingAgent.value = null;

  // 剔除不需要直接复制的字段（如果有的话，目前预设结构基本都可以直接用）
  // 使用解构和 rest 运算符获取所有其他属性
  const {
    presetMessages,
    parameters,
    priority: _priority,
    builtinSkillIds: _skills,
    ...otherProps
  } = preset;

  editDialogInitialData.value = {
    // 1. 展开所有其他属性 (name, description, icon, category, tags, virtualTimeConfig 等)
    // 使用深拷贝防止引用污染
    ...JSON.parse(JSON.stringify(otherProps)),

    // 2. 覆盖或特殊处理的字段
    profileId,
    modelId,

    // 兼容处理 parameters (扁平化映射到 editDialogInitialData)
    // 注意：EditAgentDialog 内部已经支持处理嵌套的 parameters 对象，
    // 但为了保险和统一，这里我们保留 parameters 对象传递，让 Dialog 内部去解构
    parameters: parameters
      ? JSON.parse(JSON.stringify(parameters))
      : { maxTokens: DEFAULT_MAX_OUTPUT_TOKENS },

    // 深度复制 presetMessages，并确保它们有唯一的 ID，同时保持引用关系
    presetMessages: (() => {
      const rawMessages = JSON.parse(JSON.stringify(presetMessages));
      const idMap = new Map<string, string>();

      // 第一步：生成新 ID 映射
      rawMessages.forEach((msg: any) => {
        const newId = `preset-${msg.role}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
        idMap.set(msg.id, newId);
      });

      // 第二步：重建消息，更新 ID 引用
      return rawMessages.map((msg: any) => {
        const newId = idMap.get(msg.id)!;

        // 更新 parentId
        const newParentId = msg.parentId
          ? idMap.get(msg.parentId) || null
          : null;

        // 更新 childrenIds
        const newChildrenIds = (msg.childrenIds || [])
          .map((childId: string) => idMap.get(childId))
          .filter((id: string | undefined): id is string => !!id);

        return {
          ...msg,
          id: newId,
          parentId: newParentId,
          childrenIds: newChildrenIds,
          status: "complete",
          isEnabled: true,
          timestamp: new Date().toISOString(),
        };
      });
    })(),
  };

  editDialogVisible.value = true;
}

// 编辑智能体
const handleEdit = (agent: ChatAgent) => {
  editDialogMode.value = "edit";
  editingAgent.value = agent;
  editDialogInitialData.value = null;

  editDialogVisible.value = true;
};

// 保存智能体
// 使用统一的 AgentEditData 类型，确保字段完整传递
const handleSaveAgent = async (
  data: AgentEditData,
  options: { silent?: boolean; agentId?: string } = {}
) => {
  if (editDialogMode.value === "edit") {
    const targetId = options.agentId || editingAgent.value?.id;
    if (!targetId) return;

    // 更新模式
    await agentStore.saveAgentFromEditor(data, targetId);
    if (!options.silent) {
      customMessage.success("智能体已更新");
    }
  } else {
    // 创建模式
    const newAgentId = await agentStore.saveAgentFromEditor(
      data,
      options.agentId || `agent-${crypto.randomUUID()}`,
      true
    );
    await agentStore.ensurePresetAssetsImported(newAgentId);
    customMessage.success(`智能体 "${data.name}" 创建成功`);

    // 自动选中新创建的智能体
    selectAgent(newAgentId);
  }
};

const transferMenu = ref<InstanceType<typeof AgentTransferMenu>>();
const {
  handleAgentAction,
  refreshingAgentIds,
  upgradeAgent,
  upgradeDialogVisible,
} = useAgentManagementActions({
  edit: handleEdit,
  exportAgent: (agent) => transferMenu.value?.openExport([agent.id]),
});
</script>

<template>
  <div class="agents-sidebar-content" ref="sidebarRef">
    <!-- 拖拽覆盖层 -->
    <div v-if="isDraggingOver" class="drop-overlay">
      <div class="drop-hint">
        <el-icon :size="40"><Download /></el-icon>
        <span>松开以导入智能体</span>
      </div>
    </div>

    <!-- 搜索和排序工具栏 -->
    <div class="agents-toolbar">
      <div class="toolbar-row">
        <el-input
          v-model="searchQuery"
          data-testid="chat-agent-search"
          :prefix-icon="Search"
          placeholder="搜索名称、描述或标签..."
          clearable
          size="small"
        >
          <template #suffix v-if="showLoadingIndicator">
            <el-icon class="is-loading"><Loading /></el-icon>
          </template>
        </el-input>
        <el-dropdown
          trigger="click"
          @command="handleMatchModeChange"
          placement="bottom-end"
        >
          <div>
            <el-tooltip
              :content="`搜索模式: ${matchModeOptions.find((o) => o.value === matchMode)?.desc}`"
              placement="top"
              :show-after="400"
            >
              <el-button
                size="small"
                :type="matchMode !== 'exact' ? 'primary' : ''"
                plain
                class="match-mode-btn"
              >
                {{ currentModeLabel }}
              </el-button>
            </el-tooltip>
          </div>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item
                v-for="opt in matchModeOptions"
                :key="opt.value"
                :command="opt.value"
                :class="{ 'is-active': matchMode === opt.value }"
              >
                <span>{{ opt.label }}</span>
                <span class="mode-desc">{{ opt.desc }}</span>
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
      <div class="toolbar-row">
        <el-select
          v-if="allCategories.length > 0"
          v-model="selectedCategory"
          size="small"
          placeholder="全部分类"
          style="flex: 1; min-width: 0"
        >
          <el-option label="全部分类" value="all" />
          <el-option
            v-for="cat in allCategories"
            :key="cat.value"
            :label="cat.label"
            :value="cat.value"
          />
        </el-select>
        <el-select
          v-model="agentSortBy"
          size="small"
          :style="{
            flex: allCategories.length > 0 ? '0 0 110px' : '1',
            minWidth: 0,
          }"
        >
          <el-option label="最近使用" value="lastUsed" />
          <el-option label="按名称" value="name" />
          <el-option label="创建时间" value="createdAt" />
        </el-select>
        <el-tooltip
          :content="
            isRefreshingAgents ? '正在刷新智能体列表' : '刷新智能体列表'
          "
          placement="bottom"
          :show-after="400"
        >
          <el-button
            data-testid="chat-agent-refresh"
            style="flex-shrink: 0"
            aria-label="刷新智能体列表"
            :icon="Refresh"
            circle
            size="small"
            :loading="isRefreshingAgents"
            :disabled="isRefreshingAgents"
            @click="handleRefreshAgents"
          />
        </el-tooltip>
      </div>
    </div>

    <div class="agents-list" ref="parentRef">
      <div
        v-if="displayAgents.length === 0 && !searchQuery"
        class="empty-state"
      >
        <p>暂无智能体</p>
        <p class="hint">点击下方按钮创建智能体</p>
      </div>

      <div v-else-if="displayAgents.length === 0" class="empty-state">
        <p>没有找到匹配的智能体</p>
        <p class="hint">
          {{
            isInSearchMode
              ? "尝试其他搜索关键词，或减少筛选条件"
              : "尝试其他搜索关键词"
          }}
        </p>
      </div>

      <div
        v-else
        :style="{
          height: `${totalSize}px`,
          width: '100%',
          position: 'relative',
        }"
      >
        <div
          v-for="virtualItem in virtualItems"
          :key="displayAgents[virtualItem.index].id"
          :data-index="virtualItem.index"
          :ref="(el) => virtualizer.measureElement(el as HTMLElement)"
          :style="{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            transform: `translateY(${virtualItem.start}px)`,
          }"
        >
          <AgentListItem
            :agent="displayAgents[virtualItem.index]"
            :selected="isAgentSelected(displayAgents[virtualItem.index].id)"
            :matches="getAgentMatches(displayAgents[virtualItem.index].id)"
            @select="selectAgent"
            :refreshing="
              refreshingAgentIds.has(displayAgents[virtualItem.index].id)
            "
            @action="handleAgentAction"
          />
        </div>
      </div>
    </div>

    <!-- 底部常驻添加按钮 -->
    <div class="agents-footer">
      <el-button type="primary" @click="handleOpenCreateDialog" :icon="Plus">
        添加智能体
      </el-button>
      <AgentTransferMenu ref="transferMenu" />
    </div>

    <!-- 创建智能体选择对话框 -->
    <CreateAgentDialog
      v-if="createDialogVisible"
      v-model:visible="createDialogVisible"
      @create-from-preset="createWithModel"
      @create-from-blank="createWithModel()"
    />

    <!-- 智能体编辑对话框 -->
    <EditAgentDialog
      v-if="editDialogVisible"
      v-model:visible="editDialogVisible"
      :mode="editDialogMode"
      :agent="editingAgent"
      :initial-data="editDialogInitialData"
      :save-agent="handleSaveAgent"
    />

    <AgentUpgradeDialog
      v-if="upgradeDialogVisible && upgradeAgent"
      v-model:visible="upgradeDialogVisible"
      :agent="upgradeAgent"
    />
  </div>
</template>

<style scoped>
.agents-sidebar-content {
  display: flex;
  flex-direction: column;
  height: 100%;
  position: relative;
}

.drop-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 100;
  /* 使用 rgba 确保背景半透明，配合 backdrop-filter 实现磨砂效果 */
  background-color: rgba(var(--el-color-primary-rgb), 0.1);
  border: 2px dashed var(--el-color-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  backdrop-filter: blur(var(--ui-blur));
  pointer-events: none;
  border-radius: 4px;
  margin: 4px;
}

.drop-hint {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  color: var(--el-color-primary);
  font-weight: bold;
}

.agents-toolbar {
  flex-shrink: 0;
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background-color: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  backdrop-filter: blur(var(--ui-blur));
}

.toolbar-row {
  display: flex;
  gap: 8px;
  width: 100%;
}

.match-mode-btn {
  min-width: 40px;
  padding: 0 8px;
  font-size: 12px;
}

.mode-desc {
  margin-left: 8px;
  font-size: 11px;
  color: var(--text-color-light);
}

.hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-color-light);
}

.agents-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  padding-bottom: 0;
}

.agents-footer {
  flex-shrink: 0;
  padding: 12px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  display: flex;
  gap: 8px;
}

.agents-footer .el-button {
  flex: 1;
}

.empty-state {
  text-align: center;
  padding: 40px 20px;
  color: var(--text-color-light);
}

.empty-state p {
  margin: 0;
}

.empty-state .hint {
  font-size: 12px;
  margin-top: 8px;
  opacity: 0.7;
}

.loading-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 20px;
  color: var(--text-color-secondary);
  font-size: 13px;
}

/* 滚动条样式 */
.agents-list::-webkit-scrollbar {
  width: 6px;
}

.agents-list::-webkit-scrollbar-track {
  background: transparent;
}

.agents-list::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb-color);
  border-radius: 3px;
}

.agents-list::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover-color);
}
</style>
