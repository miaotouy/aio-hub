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
import InputPanelHeader from "@/components/common/input-panel/InputPanelHeader.vue";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { computed, ref, watch, nextTick } from "vue";
import { useMeasuredVirtualizer } from "@/composables/useMeasuredVirtualizer";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatStore } from "../../stores/llmChatStore";
import type { ChatSessionIndex } from "../../../../shared/chat/session";
import type { SearchMatchMode } from "../../composables/chat/useLlmSearch";
import {
  Plus,
  Search,
  Loading,
  Operation,
  ArrowLeft,
} from "@element-plus/icons-vue";
import { useSessionList } from "../../composables/sidebar/useSessionList";
import FilterPanel from "../sidebar/FilterPanel.vue";
import SessionItem from "../sidebar/SessionItem.vue";
import SessionActionDialogs from "../sidebar/SessionActionDialogs.vue";
import { useTopicNamer } from "../../composables/chat/useTopicNamer";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { useMessageInputStore } from "../../stores/messageInputStore";

const inputStore = useMessageInputStore();
const emit = defineEmits<{ complete: [] }>();
const agentStore = useAgentStore();
const chatStore = useLlmChatStore();
const filtersOpen = ref(false);
const { settings } = useChatSettings();
const { isGenerating } = useTopicNamer();
const sessionActionsRef = ref<InstanceType<typeof SessionActionDialogs> | null>(
  null
);

const {
  searchQuery,
  showLoadingIndicator,
  displaySessions,
  isInSearchMode,
  matchMode,
  sortBy,
  sortOrder,
  filterAgent,
  filterTime,
  filterFavorite,
  availableAgents,
  hasActiveFilters,
  searchMatchesMap,
  search,
  resetFilters,
  getFieldLabel,
  getRoleLabel,
} = useSessionList(chatStore);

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

const handleMatchModeChange = (mode: SearchMatchMode) => {
  matchMode.value = mode;
  if (searchQuery.value.trim().length >= 2) {
    search(searchQuery.value.trim());
  }
};

const listRef = ref<HTMLElement | null>(null);
const virtualizer = useMeasuredVirtualizer(displaySessions, {
  getItemKey: (session) => session.id,
  getScrollElement: () => listRef.value,
  estimateSize: () => 42,
});
const virtualSessions = computed(() =>
  virtualizer.value
    .getVirtualItems()
    .map((item) => ({ ...item, session: displaySessions.value[item.index] }))
);
const totalSize = computed(() => virtualizer.value.getTotalSize());

const { selectAgent } = useLlmChatUiState();

// 处理会话点击
const handleSessionClick = (session: ChatSessionIndex) => {
  if (
    settings.value.uiPreferences.autoSwitchAgentOnSessionChange &&
    session.displayAgentId
  ) {
    const agent = agentStore.getAgentById(session.displayAgentId);
    if (agent) {
      selectAgent(session.displayAgentId, {
        syncCurrentSessionGreetings: false,
      });
    }
  }
  inputStore.handleSwitchSession(session.id);
  emit("complete");
};

const handleNewSession = () => {
  if (inputStore.handleNewSession()) emit("complete");
};

// 每个当前会话只自动定位一次，搜索结果和索引刷新后保留用户的滚动位置。
let positionedSessionId: string | null = null;
watch(
  [() => chatStore.currentSessionId, displaySessions, searchQuery],
  async ([sessionId, sessions, query], _, onCleanup) => {
    if (!sessionId || sessionId === positionedSessionId || query.trim()) return;
    const index = sessions.findIndex((session) => session.id === sessionId);
    if (index === -1) return;

    let canceled = false;
    onCleanup(() => {
      canceled = true;
    });
    await nextTick();
    if (canceled) return;
    virtualizer.value.scrollToIndex(index, { align: "center" });
    positionedSessionId = sessionId;
  },
  { immediate: true, flush: "post" }
);
</script>

<template>
  <div
    class="mini-session-list"
    :style="{
      height: filtersOpen
        ? 'var(--session-available)'
        : 'min(var(--session-available), ' +
          (displaySessions.length ? totalSize + 8 : 58) +
          'px)',
    }"
  >
    <div class="session-body" :class="{ 'filters-open': filtersOpen }">
      <div class="list-container" ref="listRef">
        <div v-if="chatStore.sessions.length === 0" class="empty-state">
          <p>暂无会话</p>
        </div>
        <div v-else-if="displaySessions.length === 0" class="empty-state">
          <p>无匹配结果</p>
        </div>

        <div
          v-else
          class="virtual-list-content"
          :style="{ height: `${totalSize}px` }"
        >
          <div
            v-for="{ session, index, start } in virtualSessions"
            :key="session.id"
            :data-index="index"
            :ref="(el) => virtualizer.measureElement(el as HTMLElement)"
            class="virtual-list-row"
            :style="{ transform: `translateY(${start}px)` }"
          >
            <SessionItem
              :session="session"
              :active="session.id === chatStore.currentSessionId"
              :is-generating="isGenerating(session.id)"
              :running="chatStore.isSessionRunning(session.id)"
              :matches="
                isInSearchMode ? searchMatchesMap.get(session.id) : undefined
              "
              :get-field-label="getFieldLabel"
              :get-role-label="getRoleLabel"
              compact
              @click="handleSessionClick"
              @command="sessionActionsRef?.handleMenuCommand"
              @toggle-favorite="sessionActionsRef?.handleToggleFavorite"
            />
          </div>
        </div>
      </div>

      <aside v-if="filtersOpen" class="filters" aria-label="排序与筛选">
        <FilterPanel
          compact
          v-model:sortBy="sortBy"
          v-model:sortOrder="sortOrder"
          v-model:filterTime="filterTime"
          v-model:filterAgent="filterAgent"
          v-model:filterFavorite="filterFavorite"
          :available-agents="availableAgents"
          :has-active-filters="hasActiveFilters"
          @reset="resetFilters"
        />
      </aside>
    </div>
    <SessionActionDialogs
      ref="sessionActionsRef"
      @delete="chatStore.deleteSession"
      @rename="
        ({ sessionId, newName }) =>
          chatStore.updateSession(sessionId, { name: newName })
      "
    />

    <InputPanelHeader
      ><div class="header">
        <el-tooltip content="新建对话" placement="top" :show-after="500">
          <el-button
            :icon="Plus"
            size="small"
            circle
            data-testid="chat-new-session"
            @click="handleNewSession"
          />
        </el-tooltip>
        <el-input
          v-model="searchQuery"
          placeholder="搜索会话..."
          :prefix-icon="Search"
          size="small"
          clearable
          class="search-input"
        >
          <template #suffix v-if="showLoadingIndicator">
            <el-icon class="is-loading"><Loading /></el-icon>
          </template>
        </el-input>
        <el-dropdown
          trigger="click"
          @command="handleMatchModeChange"
          placement="top-end"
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
        <el-button
          size="small"
          class="filter-toggle"
          :icon="filtersOpen ? ArrowLeft : Operation"
          :aria-expanded="filtersOpen"
          :type="filtersOpen || hasActiveFilters ? 'primary' : undefined"
          plain
          @click="filtersOpen = !filtersOpen"
        >
          <template v-if="filtersOpen"
            ><span class="wide-label">收起筛选</span
            ><span class="narrow-label">返回列表</span>（{{
              displaySessions.length
            }}）</template
          >
          <template v-else
            ><span class="wide-label">排序与筛选</span
            ><span class="narrow-label">筛选</span></template
          >
        </el-button>
      </div></InputPanelHeader
    >
  </div>
</template>

<style scoped>
.mini-session-list {
  container: mini-sessions / inline-size;
  display: flex;
  flex-direction: column;
  --session-available: max(
    0px,
    calc(var(--input-panel-max-height, 360px) - 16px)
  );
  min-height: 0;
  width: 100%;
}

.header {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  gap: 8px;

  align-items: center;
}

.search-input {
  flex: 1 1 0;
  min-width: min(100%, 120px);
}

.match-mode-btn {
  min-width: 36px;
  padding: 0 6px;
  font-size: 11px;
}

.mode-desc {
  margin-left: 8px;
  font-size: 11px;
  color: var(--text-color-light);
}

.session-body {
  display: flex;
  flex: 1;
  min-height: 0;
  position: relative;
}
.filters {
  box-sizing: border-box;
  width: clamp(332px, 32%, 400px);
  padding: 4px 12px 8px 16px;
  border-left: var(--border-width) solid var(--border-color);
  overflow-y: auto;
}
.narrow-label {
  display: none;
}
@container mini-sessions (width < 820px) {
  .filters-open .list-container {
    visibility: hidden;
  }
  .filters {
    position: absolute;
    inset: 0;
    width: auto;
    border: none;
    padding: 4px;
  }
}
@container input-panel (width < 820px) {
  .wide-label {
    display: none;
  }
  .narrow-label {
    display: inline;
  }
}
.list-container {
  min-width: 0;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px;
}

.list-container :deep(.session-item) {
  backdrop-filter: none;
}

.empty-state {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 50px;
  color: var(--text-color-light);
  font-size: 12px;
}

.virtual-list-content {
  position: relative;
  width: 100%;
}

.virtual-list-row {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
}
</style>
