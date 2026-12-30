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

<script lang="ts">
import type { DropdownInstance } from "element-plus";

// Shared by all session rows, including the sidebar and the input panel.
let activeSessionMenu: DropdownInstance | undefined;
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef } from "vue";
import {
  Delete,
  MoreFilled,
  Edit,
  MagicStick,
  FolderAdd,
  FolderOpened,
  Refresh,
  Operation,
  Star,
  StarFilled,
} from "@element-plus/icons-vue";
import type { ChatSessionIndex } from "../../../../shared/chat/session";
import type { MatchDetail } from "../../composables/chat/useLlmSearch";
import { formatMatchContext } from "../../composables/chat/searchPresentation";
import { useChatClock } from "../../composables/ui/useChatClock";
import Avatar from "@/components/common/Avatar.vue";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";
import { formatRelativeTime } from "@/utils/time";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { startSessionMentionDrag } from "../message-input/sessionMentionDrag";
import {
  sessionListTime,
  sessionNavigationTitle,
  type ChildActivity,
} from "../../composables/sidebar/sessionNavigation";

interface Props {
  session: ChatSessionIndex;
  active: boolean;
  compact?: boolean;
  secondaryActive?: boolean;
  allowOpenFullSession?: boolean;
  pathOnly?: boolean;
  depth?: number;
  childCount?: number;
  childActivity?: ChildActivity;
  isGenerating: boolean;
  running?: boolean;
  matches?: MatchDetail[];
  getFieldLabel: (field: any) => string;
  getRoleLabel: (role: any) => string;
}

const props = defineProps<Props>();
const now = useChatClock();
const emit = defineEmits<{
  (e: "click", session: ChatSessionIndex): void;
  (e: "command", command: string, session: ChatSessionIndex): void;
  (e: "toggle-favorite", session: ChatSessionIndex): void;
}>();

const menuRef = ref<DropdownInstance>();
const menuReference = shallowRef<{ getBoundingClientRect: () => DOMRect }>();
const menuVisible = ref(false);
let stopMentionDrag: (() => void) | undefined;
let didDrag = false;

function handlePointerDown(event: PointerEvent) {
  if (
    event.button !== 0 ||
    event.pointerType !== "mouse" ||
    !event.isPrimary ||
    (event.target as HTMLElement).closest(
      "button, [role=menuitem], .menu-dropdown"
    )
  )
    return;
  stopMentionDrag?.();
  didDrag = false;
  stopMentionDrag = startSessionMentionDrag(
    event,
    props.session.id,
    title.value,
    () => {
      didDrag = true;
    }
  );
}

function handleClick(event: MouseEvent) {
  if (didDrag && event.detail) {
    didDrag = false;
    return;
  }
  emit("click", props.session);
}

const handleMenuVisibleChange = (visible: boolean) => {
  menuVisible.value = visible;
  if (visible) {
    const previousMenu = activeSessionMenu;
    activeSessionMenu = menuRef.value;
    if (previousMenu !== activeSessionMenu) {
      previousMenu?.handleClose();
    }
  } else if (activeSessionMenu === menuRef.value) {
    activeSessionMenu = undefined;
  }
};

onBeforeUnmount(() => {
  stopMentionDrag?.();
  if (activeSessionMenu === menuRef.value) {
    activeSessionMenu = undefined;
  }
});

const handleContextMenu = async (event: MouseEvent | KeyboardEvent) => {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const x = event instanceof MouseEvent ? event.clientX : rect.right;
  const y = event instanceof MouseEvent ? event.clientY : rect.bottom;
  menuRef.value?.handleClose();
  menuReference.value = {
    getBoundingClientRect: () => new DOMRect(x, y, 0, 0),
  };
  await nextTick();
  menuRef.value?.handleOpen();
};

const agentStore = useAgentStore();

const displayAgent = computed(() => {
  const id = props.session.subAgent?.agentId ?? props.session.displayAgentId;
  return id ? agentStore.getAgentById(id) : null;
});
const title = computed(() => sessionNavigationTitle(props.session));
const agentName = computed(
  () => displayAgent.value?.displayName || displayAgent.value?.name
);

const messageCount = computed(() => {
  return props.session.messageCount ?? 0;
});

const filteredMatches = computed(() => {
  if (!props.matches) return [];
  return props.matches
    .filter((m) => m.field !== "name")
    .slice(0, props.compact ? 2 : 3)
    .map((m) => ({
      ...m,
      parts: formatMatchContext(m, props.compact ? 30 : 35),
    }));
});

const handleCommand = (command: string) => {
  emit("command", command, props.session);
};

const handleToggleFavorite = () => {
  emit("toggle-favorite", props.session);
};
</script>

<template>
  <div
    class="session-item chat-nav-item"
    :class="{
      active,
      compact,
      'secondary-active': secondaryActive,
      'path-only': pathOnly,
      'menu-open': menuVisible,
    }"
    data-testid="chat-session-item"
    data-kind="session"
    :data-selected="active"
    :data-depth="depth ?? 0"
    :data-favorite="!!session.isFavorite"
    :data-running="!!running"
    :data-session-id="session.id"
    :data-session-active="active"
    :aria-current="active ? true : undefined"
    :aria-description="secondaryActive ? '右栏当前子会话' : undefined"
    role="button"
    tabindex="0"
    @click="handleClick"
    @pointerdown="handlePointerDown"
    @dragstart.prevent
    @keydown.enter.self.prevent="emit('click', session)"
    @keydown.space.self.prevent="emit('click', session)"
    @keydown.shift.f10.prevent.stop="handleContextMenu"
    @keydown.context-menu.prevent.stop="handleContextMenu"
    @contextmenu.prevent.stop="handleContextMenu"
  >
    <div class="session-content chat-nav-item-content">
      <div class="session-title chat-nav-item-heading">
        <template v-if="displayAgent">
          <el-tooltip
            :content="`当前使用: ${displayAgent.displayName || displayAgent.name}`"
            placement="top"
            :show-after="50"
          >
            <Avatar
              class="chat-nav-avatar"
              :src="resolveAgentAvatarPath(displayAgent) || ''"
              :alt="displayAgent.displayName || displayAgent.name"
              :size="compact ? 16 : 20"
              shape="square"
              :radius="compact ? 3 : 4"
            />
          </el-tooltip>
        </template>
        <el-tooltip
          :content="title"
          placement="top"
          :show-after="1000"
          :disabled="!title"
        >
          <span
            class="title-text chat-nav-title"
            :class="{ generating: isGenerating }"
          >
            {{ title }}
          </span>
        </el-tooltip>
        <el-tooltip
          v-if="running"
          content="运行中"
          placement="top"
          :show-after="200"
        >
          <span
            class="session-running chat-nav-running"
            role="img"
            aria-label="运行中"
          />
        </el-tooltip>
      </div>

      <div v-if="childCount" class="child-summary chat-nav-details">
        <span v-if="childCount" class="child-count"
          >{{ childCount }} 个子会话</span
        >
        <span v-if="childActivity?.running" class="child-running"
          >{{ childActivity.running }} 运行中</span
        >
        <span v-if="childActivity?.approvals" class="child-approval"
          >{{ childActivity.approvals }} 待审批</span
        >
      </div>

      <!-- 搜索匹配详情 -->
      <div
        v-if="filteredMatches.length > 0"
        class="match-details chat-nav-matches"
      >
        <div
          v-for="(match, index) in filteredMatches"
          :key="index"
          class="match-item"
        >
          <span class="match-field">
            {{ getFieldLabel(match.field)
            }}{{ match.role ? `(${getRoleLabel(match.role)})` : "" }}:
          </span>
          <div class="match-context" :title="match.context">
            <template v-for="(part, pIdx) in match.parts" :key="pIdx">
              <span v-if="part.isMatch" class="highlight">{{ part.text }}</span>
              <span v-else>{{ part.text }}</span>
            </template>
          </div>
        </div>
        <div v-if="matches && matches.length > 3" class="match-more">
          +{{ matches.length - 3 }} 处匹配
        </div>
      </div>

      <div class="session-info chat-nav-item-bottom">
        <div class="chat-nav-meta">
          <span v-if="(depth ?? 0) > 2" class="session-depth"
            >{{ depth }} 级</span
          >
          <span
            v-if="session.subAgent && agentName"
            class="session-agent"
            :title="agentName"
            >{{ agentName }}</span
          >
          <span v-else class="message-count">{{ messageCount }} 条</span>
          <span class="session-time chat-nav-time">{{
            formatRelativeTime(sessionListTime(session), now)
          }}</span>
        </div>
        <div class="chat-nav-item-actions">
          <el-dropdown
            :persistent="false"
            ref="menuRef"
            :virtual-ref="menuReference"
            :show-arrow="false"
            popper-class="chat-nav-popper chat-nav-item-menu chat-nav-session-menu"
            @visible-change="handleMenuVisibleChange"
            @command="handleCommand"
            trigger="click"
            class="menu-dropdown"
          >
            <div
              @click.stop
              @keydown.stop
              @pointerdown="menuReference = undefined"
              @keydown.capture="menuReference = undefined"
            >
              <el-tooltip content="更多操作" placement="top" :show-after="500">
                <el-button
                  :icon="MoreFilled"
                  size="small"
                  text
                  class="btn-menu"
                  aria-label="更多操作"
                />
              </el-tooltip>
            </div>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  v-if="allowOpenFullSession && session.subAgent"
                  command="open-full-session"
                  :icon="Operation"
                >
                  打开完整会话
                </el-dropdown-item>
                <el-dropdown-item
                  command="generate-name"
                  :icon="MagicStick"
                  :disabled="isGenerating"
                >
                  {{ isGenerating ? "生成中..." : "生成标题" }}
                </el-dropdown-item>
                <el-dropdown-item command="rename" :icon="Edit">
                  重命名
                </el-dropdown-item>
                <el-dropdown-item command="move-to-folder" :icon="FolderAdd">
                  移动到收藏夹
                </el-dropdown-item>
                <el-dropdown-item command="export" :icon="Operation">
                  导出会话
                </el-dropdown-item>
                <el-dropdown-item
                  command="reload"
                  :icon="Refresh"
                  :disabled="isGenerating"
                >
                  重新加载会话
                </el-dropdown-item>
                <el-dropdown-item command="open-directory" :icon="FolderOpened">
                  打开目录
                </el-dropdown-item>
                <el-dropdown-item command="delete" :icon="Delete">
                  删除会话
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <div @click.stop @keydown.stop>
            <el-tooltip
              :content="session.isFavorite ? '取消收藏' : '收藏会话'"
              placement="top"
              :show-after="500"
            >
              <el-button
                text
                size="small"
                :class="[
                  'favorite-star',
                  { 'is-favorite': session.isFavorite },
                ]"
                :aria-label="session.isFavorite ? '取消收藏' : '收藏会话'"
                @click="handleToggleFavorite"
              >
                <el-icon>
                  <StarFilled v-if="session.isFavorite" />
                  <Star v-else />
                </el-icon>
              </el-button>
            </el-tooltip>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.session-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px;
  margin-bottom: 4px;
  min-height: 67px;
  box-sizing: border-box;
  border-radius: 6px;
  cursor: pointer;
  user-select: none;
  transition: all 0.2s;
  border: 1px solid transparent;
  backdrop-filter: blur(var(--ui-blur));
}

.session-item:hover {
  background-color: var(--hover-bg);
  border-color: var(--border-color);
}

.session-item.active {
  background-color: rgba(var(--primary-color-rgb), 0.1);
  border-color: var(--primary-color);
}

.session-item.secondary-active:not(.active) {
  background-color: rgba(var(--primary-color-rgb), 0.08);
  border-color: rgba(var(--primary-color-rgb), 0.35);
}
.session-item.path-only:not(:hover):not(:focus-within):not(.active) {
  opacity: 0.65;
}
.session-agent {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  min-width: 0;
}
.child-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 6px;
  font-size: 11px;
  color: var(--text-color-secondary, var(--text-color-light));
}
.session-depth,
.child-count,
.child-running,
.child-approval {
  white-space: nowrap;
}
.child-running {
  color: var(--primary-color);
}
.child-approval {
  color: var(--el-color-warning);
}

.session-content {
  flex: 1;
  min-width: 0;
}

.session-title {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-color);
  margin-bottom: 4px;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
}

.session-running {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 18px;
  height: 18px;
  color: var(--primary-color);
}

.session-running::before {
  content: "";
  width: 8px;
  height: 8px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: session-spin 1s linear infinite;
}

@keyframes session-spin {
  to {
    transform: rotate(1turn);
  }
}

@media (prefers-reduced-motion: reduce) {
  .session-running::before {
    animation: none;
  }
}

.title-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
  position: relative;
}

.favorite-star {
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--text-color-light);
  opacity: 0;
  transform: scale(0.96);
  transition:
    opacity 0.2s,
    color 0.2s,
    transform 0.2s;
}

.session-item:hover .favorite-star,
.session-item:focus-within .favorite-star,
.favorite-star.is-favorite {
  opacity: 0.72;
}

.favorite-star:hover,
.favorite-star.is-favorite {
  color: #f7ba2a;
}

.favorite-star:active {
  transform: scale(0.9);
}

.favorite-star.is-favorite {
  opacity: 1;
  transform: scale(1);
}

.match-details {
  margin: 2px 0 4px 0;
  font-size: 11px;
  color: var(--text-color-secondary);
}

.match-item {
  display: flex;
  gap: 4px;
  align-items: baseline;
}

.match-field {
  flex-shrink: 0;
  color: var(--text-color-light);
  font-size: 10px;
}

.match-context {
  color: var(--text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: flex;
  align-items: center;
}

.highlight {
  color: var(--primary-color);
  background-color: rgba(var(--primary-color-rgb), 0.15);
  padding: 0 2px;
  border-radius: 2px;
  font-weight: 500;
}

.match-more {
  font-size: 10px;
  color: var(--primary-color);
  margin-top: 2px;
}

/* 生成中的标题 - 扫光动画 */
.title-text.generating {
  background: linear-gradient(
    90deg,
    var(--text-color) 0%,
    var(--text-color) 40%,
    var(--primary-color) 50%,
    var(--text-color) 60%,
    var(--text-color) 100%
  );
  background-size: 200% 100%;
  background-clip: text;
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  animation: shimmer 2s infinite linear;
}

@keyframes shimmer {
  0% {
    background-position: 200% 0;
  }
  100% {
    background-position: -200% 0;
  }
}

.session-item:has(.title-text.generating) {
  animation: pulse-border 2s infinite ease-in-out;
}

@keyframes pulse-border {
  0%,
  100% {
    border-color: var(--border-color);
  }
  50% {
    border-color: var(--primary-color);
    box-shadow: 0 0 8px rgba(var(--primary-color-rgb), 0.3);
  }
}

.session-info {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-color-light);
}

.chat-nav-meta,
.chat-nav-item-actions {
  display: flex;
  align-items: center;
  gap: inherit;
}

.chat-nav-meta {
  min-width: 0;
}

.chat-nav-item-actions {
  flex: none;
  margin-inline-start: auto;
}

.message-count {
  background-color: var(--container-bg);
  padding: 1px 6px;
  border-radius: 3px;
}

.btn-menu {
  opacity: 0;
  transition: all 0.2s;
}

.session-item:hover .btn-menu,
.session-item:focus-within .btn-menu,
.session-item.menu-open .btn-menu {
  opacity: 1;
}

.session-time {
  white-space: nowrap;
}

.session-item.compact {
  padding: 4px 6px;
  margin-bottom: 2px;
  min-height: 40px;
}

.compact .session-title {
  font-size: 13px;
}

.compact .session-info {
  gap: 6px;
  font-size: 11px;
}

.compact .chat-nav-meta {
  flex: 1;
}

.compact .session-time {
  margin-inline-start: auto;
}

.compact .chat-nav-item-actions {
  margin-inline-start: 0;
}

.compact .message-count {
  font-size: 10px;
  padding: 0 4px;
}

.compact .btn-menu {
  opacity: 0.7;
}

.compact:hover .btn-menu,
.compact:focus-within .btn-menu,
.compact.menu-open .btn-menu {
  opacity: 1;
}

@container mini-sessions (min-width: 480px) {
  .session-item.compact {
    min-height: 40px;
    padding-block: 5px;
  }

  .session-content {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    column-gap: 12px;
  }

  .session-title {
    margin-bottom: 0;
  }

  .session-info {
    grid-area: 1 / 2;
  }

  .session-agent {
    max-width: 12ch;
  }

  .match-details,
  .child-summary {
    grid-column: 1 / -1;
  }
}
</style>
