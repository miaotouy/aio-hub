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
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { ref, computed, watch, nextTick, onScopeDispose } from "vue";
import { ChevronDown, ChevronRight } from "lucide-vue-next";
import { useChatPanelActions } from "@/tools/sub-agent/composables/useChatPanelActions";
import { isActiveTaskState } from "@/tools/sub-agent/components/backgroundTaskPresentation";
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import { useChatWorkspace } from "../../composables/ui/useChatWorkspace";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  buildSessionNavigation,
  CHILD_PAGE_SIZE,
  flattenSessionNavigation,
  sessionAncestors,
  sessionRootId,
  type ChildActivity,
} from "../../composables/sidebar/sessionNavigation";
import { useMeasuredVirtualizer } from "@/composables/useMeasuredVirtualizer";
import SessionToolbar from "./SessionToolbar.vue";
import type { SearchMatchMode } from "../../composables/chat/useLlmSearch";
import { customMessage } from "@/utils/customMessage";
import type { ChatSessionIndex } from "../../../../shared/chat/session";

import SessionItem from "./SessionItem.vue";
import FilterPanel from "./FilterPanel.vue";
import SessionActionDialogs from "./SessionActionDialogs.vue";
import FavoriteManagerDialog from "./FavoriteManagerDialog.vue";
import BatchManagerDialog from "./BatchManagerDialog.vue";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useSessionsSidebarLogic } from "../../composables/sidebar/useSessionsSidebarLogic";

interface Props {
  sessions: ChatSessionIndex[];
  currentSessionId: string | null;
  isClearingEmptySessions?: boolean;
  isRefreshingSessionIndex?: boolean;
}

interface Emits {
  (e: "switch", sessionId: string): void;
  (e: "delete", sessionId: string): void;
  (e: "clear-empty-sessions", data: { orderedSessionIds: string[] }): void;
  (e: "refresh-session-index"): void;
  (e: "new-session", data: { agentId: string; name?: string }): void;
  (e: "rename", data: { sessionId: string; newName: string }): void;
  (e: "session-updated"): void;
}

const props = defineProps<Props>();
const chatStore = useLlmChatStore();
const emit = defineEmits<Emits>();

const {
  searchQuery,
  showLoadingIndicator,
  displaySessions,
  sortedSessions,
  isFiltering,
  isInSearchMode,
  matchMode,
  sortBy,
  sortOrder,
  filterAgent,
  filterTime,
  filterFavorite,
  availableAgents,
  hasActiveFilters,
  emptySessionsCount,
  searchMatchesMap,
  isGenerating,
  search,
  handleQuickNewSession,
  resetFilters,
  confirmClearEmptySessions,
  getFieldLabel,
  getRoleLabel,
  settings,
  agentStore,
} = useSessionsSidebarLogic({ props, emit });

const isNewSessionDraftActive = computed(
  () =>
    !!props.currentSessionId &&
    !props.sessions.some((session) => session.id === props.currentSessionId)
);

const handleMatchModeChange = (mode: SearchMatchMode) => {
  matchMode.value = mode;
  if (searchQuery.value.trim().length >= 2) {
    search(searchQuery.value.trim());
  }
};

const sessionActionsRef = ref<InstanceType<typeof SessionActionDialogs> | null>(
  null
);
const favoriteManagerVisible = ref(false);
const batchManagerVisible = ref(false);

const navigation = computed(() => buildSessionNavigation(props.sessions));
const expanded = ref(new Set<string>());
const limits = ref(new Map<string, number>());
const childActivity = ref(new Map<string, ChildActivity>());
function updateActivity() {
  const next = new Map<string, ChildActivity>();
  for (const task of subAgentTasks.listTasks()) {
    if (!task.childSessionId || !isActiveTaskState(task.state)) continue;
    const total = next.get(task.childSessionId) ?? { running: 0, approvals: 0 };
    if (task.state === "awaiting_approval") total.approvals++;
    else total.running++;
    next.set(task.childSessionId, total);
  }
  if (
    next.size !== childActivity.value.size ||
    [...next].some(([id, value]) => {
      const previous = childActivity.value.get(id);
      return (
        previous?.running !== value.running ||
        previous.approvals !== value.approvals
      );
    })
  )
    childActivity.value = next;
}
onScopeDispose(subAgentTasks.subscribe(updateActivity));
updateActivity();

const tree = computed(() =>
  flattenSessionNavigation({
    navigation: navigation.value,
    sortedSessions: sortedSessions.value,
    matches: new Set(displaySessions.value.map((session) => session.id)),
    filtering: isFiltering.value,
    expanded: expanded.value,
    limits: limits.value,
    activity: childActivity.value,
  })
);
const rows = computed(() => tree.value.rows);
const parentRef = ref<HTMLElement | null>(null);
const virtualizer = useMeasuredVirtualizer(rows, {
  getItemKey: (row) => row.key,
  getScrollElement: () => parentRef.value,
  estimateSize: (index) => {
    const row = rows.value[index];
    return row?.kind === "more" ? 31 : row?.depth ? 53 : 71;
  },
  overscan: 10,
});
const virtualItems = computed(() => virtualizer.value.getVirtualItems());
const totalSize = computed(() => virtualizer.value.getTotalSize());

function toggleBranch(id: string) {
  if (expanded.value.has(id)) expanded.value.delete(id);
  else expanded.value.add(id);
}
function showMore(id: string) {
  limits.value.set(
    id,
    (limits.value.get(id) ?? CHILD_PAGE_SIZE) + CHILD_PAGE_SIZE
  );
}

const workspace = useChatWorkspace();
const { openTaskPanel } = useChatPanelActions();
const activeChildId = computed(() =>
  workspace.workspaceUi.value.expanded
    ? workspace.panels.value.find(
        (panel) =>
          panel.id === workspace.activeView.value && panel.placement === "pane"
      )?.childSessionId
    : undefined
);
async function revealSession(id: string, align: "center" | "auto" = "center") {
  if (!isFiltering.value) {
    const ancestors = sessionAncestors(navigation.value, id);
    for (const owner of ancestors) expanded.value.add(owner);
    // Reveal from the root so each parent is visible before locating its child.
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const owner = ancestors[i];
      const target = ancestors[i - 1] ?? id;
      while (
        !rows.value.some(
          (row) => row.kind === "session" && row.session.id === target
        ) &&
        (limits.value.get(owner) ?? CHILD_PAGE_SIZE) <
          (navigation.value.children.get(owner)?.length ?? 0)
      )
        showMore(owner);
    }
  }
  await nextTick();
  const index = rows.value.findIndex(
    (row) => row.kind === "session" && row.session.id === id
  );
  if (index < 0) return false;
  virtualizer.value.scrollToIndex(index, { align });
  return true;
}

const scrollToCurrentSession = async () => {
  const id = activeChildId.value ?? props.currentSessionId;
  if (id && !(await revealSession(id)))
    customMessage.info("当前会话在当前筛选条件下不可见");
};
watch(
  [activeChildId, () => props.currentSessionId],
  ([child, selected]) => {
    const id = child ?? selected;
    if (id && navigation.value.parent.has(id)) void revealSession(id, "auto");
  },
  { flush: "post", immediate: true }
);

const { selectAgent } = useLlmChatUiState();
const errors = createModuleErrorHandler("llm-chat/sidebar-navigation");
function selectSessionAgent(session: ChatSessionIndex) {
  if (
    settings.value.uiPreferences.autoSwitchAgentOnSessionChange &&
    session.displayAgentId &&
    agentStore.getAgentById(session.displayAgentId)
  )
    selectAgent(session.displayAgentId, { syncCurrentSessionGreetings: false });
}
function handleSessionClick(session: ChatSessionIndex) {
  const rootId = sessionRootId(navigation.value, session.id);
  const taskId = session.subAgent?.latestTaskId;
  const root =
    rootId !== session.id ? navigation.value.byId.get(rootId) : undefined;
  if (!root || !taskId) {
    if (session.subAgent) workspace.setExpanded(false);
    else selectSessionAgent(session);
    emit("switch", session.id);
    return;
  }
  selectSessionAgent(root);
  void openTaskPanel({
    taskId,
    childSessionId: session.id,
    sourceSessionId: root.id,
  }).catch((error) =>
    errors.handle(error, { userMessage: "打开子会话失败，请重试" })
  );
}
function handleRowCommand(command: string, session: ChatSessionIndex) {
  if (command === "open-full-session") {
    workspace.setExpanded(false);
    emit("switch", session.id);
  } else sessionActionsRef.value?.handleMenuCommand(command, session);
}

const handleBatchManagerSwitch = (sessionId: string) => {
  const session = props.sessions.find((item) => item.id === sessionId);
  if (session) {
    handleSessionClick(session);
  } else {
    emit("switch", sessionId);
  }
};
</script>

<template>
  <div class="sessions-sidebar chat-nav-page" data-page="sessions">
    <SessionToolbar
      v-model="searchQuery"
      :match-mode="matchMode"
      :current-session-id="currentSessionId"
      :matching-roots="tree.matchingRoots"
      :total-roots="tree.totalRoots"
      :empty-sessions-count="emptySessionsCount"
      :show-loading-indicator="showLoadingIndicator"
      :has-active-filters="hasActiveFilters"
      :is-refreshing-session-index="isRefreshingSessionIndex"
      :is-clearing-empty-sessions="isClearingEmptySessions"
      @match="handleMatchModeChange"
      @create="handleQuickNewSession"
      @favorites="favoriteManagerVisible = true"
      @batch="batchManagerVisible = true"
      @refresh="emit('refresh-session-index')"
      @clear="confirmClearEmptySessions"
      @locate="scrollToCurrentSession"
    >
      <FilterPanel
        v-model:sortBy="sortBy"
        v-model:sortOrder="sortOrder"
        v-model:filterTime="filterTime"
        v-model:filterAgent="filterAgent"
        v-model:filterFavorite="filterFavorite"
        :available-agents="availableAgents"
        :has-active-filters="hasActiveFilters"
        @reset="resetFilters"
      />
    </SessionToolbar>

    <div class="sessions-list chat-nav-list" ref="parentRef">
      <div v-if="sessions.length === 0" class="empty-state">
        <p>暂无历史会话</p>
        <p class="hint">
          {{
            isNewSessionDraftActive
              ? "历史会话将显示在此"
              : "点击上方 ＋ 新建会话"
          }}
        </p>
      </div>

      <div v-else-if="rows.length === 0" class="empty-state">
        <p>未找到匹配的会话</p>
        <p class="hint" v-if="isInSearchMode">尝试其他搜索关键词</p>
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
          :key="rows[virtualItem.index].key"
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
          <template v-for="row in [rows[virtualItem.index]]" :key="row.key">
            <div
              class="navigation-row chat-nav-tree-row"
              :data-depth="row.depth"
              :style="{
                '--_chat-nav-indent-depth': Math.min(row.depth, 2),
              }"
            >
              <template v-if="row.kind === 'session'">
                <button
                  v-if="row.childCount && !isFiltering"
                  type="button"
                  class="branch-toggle"
                  :aria-expanded="row.expanded"
                  :aria-label="row.expanded ? '收起子会话' : '展开子会话'"
                  @click="toggleBranch(row.session.id)"
                >
                  <ChevronDown v-if="row.expanded" :size="14" />
                  <ChevronRight v-else :size="14" />
                </button>
                <span
                  v-else-if="navigation.parent.size"
                  class="branch-spacer"
                  aria-hidden="true"
                />
                <SessionItem
                  :session="row.session"
                  :active="row.session.id === currentSessionId"
                  :secondary-active="row.session.id === activeChildId"
                  :path-only="row.pathOnly"
                  :compact="row.depth > 0"
                  allow-open-full-session
                  :depth="row.depth"
                  :child-count="row.childCount"
                  :child-activity="row.activity"
                  :is-generating="isGenerating(row.session.id)"
                  :running="
                    chatStore.isSessionRunning(row.session.id) ||
                    !!childActivity.get(row.session.id)?.running
                  "
                  :matches="
                    row.pathOnly
                      ? undefined
                      : searchMatchesMap.get(row.session.id)
                  "
                  :get-field-label="getFieldLabel"
                  :get-role-label="getRoleLabel"
                  @click="handleSessionClick"
                  @command="handleRowCommand"
                  @toggle-favorite="sessionActionsRef?.handleToggleFavorite"
                />
              </template>
              <button
                v-else
                type="button"
                class="more-children"
                @click="showMore(row.parentId)"
              >
                还有 {{ row.remaining }} 项
              </button>
            </div>
          </template>
        </div>
      </div>
    </div>

    <SessionActionDialogs
      ref="sessionActionsRef"
      @delete="emit('delete', $event)"
      @rename="emit('rename', $event)"
      @session-updated="emit('session-updated')"
    />

    <FavoriteManagerDialog
      v-if="favoriteManagerVisible"
      v-model="favoriteManagerVisible"
    />

    <BatchManagerDialog
      v-if="batchManagerVisible"
      v-model="batchManagerVisible"
      @switch="handleBatchManagerSwitch"
    />
  </div>
</template>

<style scoped>
.sessions-sidebar {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.navigation-row {
  display: flex;
  align-items: flex-start;
  padding-inline-start: calc(
    var(--_chat-nav-indent-depth) * var(--chat-nav-session-indent-step, 12px)
  );
  gap: 2px;
}
.navigation-row :deep(.session-item) {
  flex: 1;
  min-width: 0;
}
.branch-toggle,
.more-children {
  color: var(--text-color);
  background: transparent;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
}
.branch-toggle {
  display: grid;
  place-items: center;
  width: 22px;
  height: 28px;
  margin-top: 4px;
  flex: none;
}
.branch-spacer {
  width: 22px;
  flex: none;
}
.more-children {
  flex: 1;
  text-align: start;
  padding: 5px 9px 5px 33px;
}
.branch-toggle:hover,
.more-children:hover {
  background: var(--hover-bg);
}

.sessions-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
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

.el-button + .el-button {
  margin-left: 0px;
}
</style>
