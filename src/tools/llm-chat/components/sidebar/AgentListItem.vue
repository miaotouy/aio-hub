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
import { computed, ref } from "vue";
import { MoreFilled } from "@element-plus/icons-vue";
import AgentActionMenuItems from "@/tools/agent-manager/components/management/AgentActionMenuItems.vue";
import type { AgentManagementAction } from "@/tools/agent-manager/composables/useAgentManagementActions";
import Avatar from "@/components/common/Avatar.vue";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";
import type { ChatAgent } from "@/shared/agents/types";
import type { MatchDetail } from "../../composables/chat/useLlmSearch";
import {
  getFieldLabel,
  formatMatchContext,
} from "../../composables/chat/searchPresentation";

const props = defineProps<{
  agent: ChatAgent;
  selected: boolean;
  refreshing: boolean;
  hasUpdate?: boolean;
  matches?: MatchDetail[];
}>();

const emit = defineEmits<{
  (e: "select", id: string): void;
  (e: "action", action: AgentManagementAction, agent: ChatAgent): void;
}>();

function handleCommand(action: AgentManagementAction) {
  emit("action", action, props.agent);
}

const isHovered = ref(false);
const isMenuOpen = ref(false);
const contextMenuRef = ref<any>(null);
const clickMenuRef = ref<any>(null);

const avatarSrc = computed(() => {
  return resolveAgentAvatarPath(props.agent);
});

const handleVisibleChange = (visible: boolean, source: "context" | "click") => {
  isMenuOpen.value = visible;
  if (visible) {
    // 如果一个菜单打开，确保另一个关闭
    if (source === "context") {
      clickMenuRef.value?.handleClose();
    } else {
      contextMenuRef.value?.handleClose();
    }
  }
};

// 只有在 hover 或菜单打开时才显示操作按钮区域
// 只有在确实需要交互时才渲染 el-dropdown，极大提升长列表性能
const showActions = computed(() => isHovered.value || isMenuOpen.value);

const filteredMatches = computed(() => {
  if (!props.matches) return [];
  return props.matches
    .filter((m) => m.field !== "name" && m.field !== "displayName")
    .slice(0, 3)
    .map((m) => ({
      ...m,
      parts: formatMatchContext(m, 35),
    }));
});
</script>

<template>
  <div
    class="agent-item chat-nav-item"
    data-testid="chat-agent-item"
    data-kind="agent"
    :data-selected="selected"
    :data-agent-id="agent.id"
    :class="{ selected }"
    @click="$emit('select', agent.id)"
    @mouseenter="isHovered = true"
    @mouseleave="isHovered = false"
  >
    <Avatar
      :src="avatarSrc || ''"
      :alt="agent.displayName || agent.name"
      class="agent-icon chat-nav-avatar"
      :class="{ selected }"
    />

    <div class="agent-info chat-nav-item-content">
      <div class="agent-name chat-nav-title">
        {{ agent.displayName || agent.name }}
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
          <span class="match-field"
            >{{ getFieldLabel(match.field)
            }}{{ match.role ? `(${match.role})` : "" }}:</span
          >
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

      <!-- 只在选中且无搜索结果时显示详细信息 -->
      <div
        v-else-if="selected && agent.description"
        class="agent-desc chat-nav-details"
      >
        {{ agent.description }}
      </div>
    </div>

    <!-- 操作菜单（支持右键） -->
    <el-dropdown
      :persistent="false"
      v-if="showActions"
      ref="contextMenuRef"
      trigger="contextmenu"
      popper-class="chat-nav-popper chat-nav-item-menu chat-nav-agent-menu"
      class="agent-context-menu"
      @visible-change="(v: boolean) => handleVisibleChange(v, 'context')"
      @command="handleCommand"
    >
      <!-- 整个列表项作为右键触发区域，绝对定位覆盖 -->
      <div class="context-menu-trigger" />

      <template #dropdown>
        <AgentActionMenuItems
          :refreshing="refreshing"
          :has-update="hasUpdate"
        />
      </template>
    </el-dropdown>

    <!-- 三点按钮菜单（支持点击） -->
    <div class="agent-actions chat-nav-item-actions" @click.stop>
      <button
        v-if="hasUpdate"
        class="update-dot"
        title="查看模板更新"
        aria-label="查看模板更新"
        @click="handleCommand('templates')"
      />
      <el-dropdown
        :persistent="false"
        v-if="showActions"
        ref="clickMenuRef"
        trigger="click"
        popper-class="chat-nav-popper chat-nav-item-menu chat-nav-agent-menu"
        @visible-change="(v: boolean) => handleVisibleChange(v, 'click')"
        @command="handleCommand"
      >
        <el-button
          text
          circle
          :icon="MoreFilled"
          class="action-btn"
          aria-label="更多操作"
        />
        <template #dropdown>
          <AgentActionMenuItems
            :refreshing="refreshing"
            :has-update="hasUpdate"
          />
        </template>
      </el-dropdown>
    </div>
  </div>
</template>

<style scoped>
.agent-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  margin-bottom: 8px;
  cursor: pointer;
  transition: all 0.2s;
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  background-color: var(--container-bg);

  backdrop-filter: blur(var(--ui-blur));
  position: relative; /* 确保 hover 状态正确 */
}

.agent-item:hover {
  background-color: var(--hover-bg);
}

.agent-item.selected {
  border-color: color-mix(
    in srgb,
    var(--primary-color) 42%,
    var(--border-color)
  );
  background: color-mix(in srgb, var(--primary-color) 10%, var(--card-bg));
}

.agent-icon {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border-radius: 6px;
  transition: all 0.2s;
  font-size: 24px;
}

.agent-icon.selected {
  width: 48px;
  height: 48px;
  font-size: 32px;
  border-radius: 8px;
}

.agent-info {
  flex: 1;
  min-width: 0;
}

.agent-name {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-color);
  margin-bottom: 4px;
}

.agent-desc {
  font-size: 11px;
  color: var(--text-color-light);
  margin-top: 4px;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
}

.match-details {
  margin-top: 4px;
  font-size: 11px;
  color: var(--text-color-secondary);
}

.match-item {
  display: flex;
  gap: 4px;
  margin-bottom: 2px;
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

.agent-actions {
  display: flex;
  align-items: center;
  min-width: 28px;
  height: 28px;
  position: relative;
  z-index: 2; /* 确保在右键触发层之上 */
}

.update-dot {
  position: absolute;
  right: 100%;
  width: 16px;
  height: 28px;
  border: 0;
  padding: 0;
  background: transparent;
  cursor: pointer;
}
.update-dot::before {
  content: "";
  display: block;
  margin: auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--primary-color);
}

.action-btn {
  width: 28px;
  height: 28px;
  font-size: 16px;
}

/* 右键菜单触发器 */
.agent-context-menu {
  position: absolute;
  inset: 0;
  z-index: 1;
}

.context-menu-trigger {
  width: 100%;
  height: 100%;
}

.agent-item.selected::before {
  content: "";
  position: absolute;
  inset-inline-start: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 18px;
  max-height: 50%;
  border-radius: 99px;
  background: var(--primary-color);
  pointer-events: none;
}
</style>
