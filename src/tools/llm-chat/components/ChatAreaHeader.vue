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
import { computed, inject, nextTick, ref, shallowRef } from "vue";
import {
  ElTooltip,
  ElIcon,
  ElDropdown,
  type DropdownInstance,
} from "element-plus";
import {
  UserRoundPlus,
  Settings2,
  AlertCircle,
  ChevronDown,
  PanelRight,
} from "lucide-vue-next";
import CreateUserProfileDialog from "@/tools/user-profile-manager/components/user-profile/CreateUserProfileDialog.vue";
import { useTitleBarSlot } from "@/composables/useTitleBarSlot";
import ComponentHeader from "@/components/ComponentHeader.vue";
import Avatar from "@/components/common/Avatar.vue";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import {
  useThemeAppearance,
  getBlendedBackgroundColor,
} from "@/composables/useThemeAppearance";
import { useChatSettings } from "../composables/settings/useChatSettings";
import { useChatAreaContext } from "../composables/useChatAreaContext";
import ViewModeSwitcher from "./message/ViewModeSwitcher.vue";
import ChatAgentActionDialogs from "./ChatAgentActionDialogs.vue";
import AgentActionMenuItems from "@/tools/agent-manager/components/management/AgentActionMenuItems.vue";
import { useAgentPresetUpdates } from "@/tools/agent-manager/composables/useAgentPresetUpdates";
import QuickAgentSwitch from "@/tools/agent-manager/components/selectors/QuickAgentSwitch.vue";
import { useChatWorkspace } from "../composables/ui/useChatWorkspace";
import { CHAT_WORKSPACE_CONTEXT } from "../types/workspaceContext";
const workspace = useChatWorkspace();
const workspaceContext = inject(CHAT_WORKSPACE_CONTEXT);
const paneExpanded = computed(
  () =>
    workspaceContext?.paneVisible.value ?? workspace.workspaceUi.value.expanded
);
function togglePane() {
  const visible = paneExpanded.value;
  if (!visible) workspaceContext?.revealPane();
  workspace.setExpanded(!visible);
}

interface Props {
  isDetached?: boolean;
}

interface Emits {
  (e: "drag-start", event: MouseEvent): void;
  (e: "detach"): void;
}

const props = withDefaults(defineProps<Props>(), {
  isDetached: false,
});
const emit = defineEmits<Emits>();

const { settings } = useChatSettings();
useThemeAppearance();

const context = useChatAreaContext();
const {
  currentAgent,
  currentModel,
  modelIcon,
  effectiveUserProfile,
  agentAvatarSrc,
  userProfileAvatarSrc,
  sortedAgents,
  showChatSettings,
  handleEditAgent,
  handleSelectModel,
  handleQuickSwitchAgent,
  handleEditUserProfile,
} = context;

const creatingProfile = ref(false);
const profileSource = computed(() =>
  effectiveUserProfile.value?.id === currentAgent.value?.userProfileId
    ? "智能体绑定"
    : "全局选择"
);
const headerRef = ref<InstanceType<typeof ComponentHeader>>();
const agentInfoRef = ref<HTMLElement | null>(null);
const isAgentSwitchVisible = ref(false);
const agentSwitchPosition = ref({ x: 0, y: 0 });

const { updates: presetUpdates } = useAgentPresetUpdates();
const agentActions = ref<InstanceType<typeof ChatAgentActionDialogs>>();
const agentMenu = ref<DropdownInstance>();
const menuTarget = shallowRef<{
  id: string;
  getBoundingClientRect: () => DOMRect;
}>();
async function openAgentMenu({ clientX, clientY }: MouseEvent) {
  if (!currentAgent.value) return;
  isAgentSwitchVisible.value = false;
  menuTarget.value = {
    id: currentAgent.value.id,
    getBoundingClientRect: () => new DOMRect(clientX, clientY, 0, 0),
  };
  await nextTick();
  agentMenu.value?.handleOpen();
}

const handleAgentInfoClick = (e: MouseEvent) => {
  agentMenu.value?.handleClose();
  const rect = agentInfoRef.value?.getBoundingClientRect();
  if (rect) {
    agentSwitchPosition.value = {
      x: rect.left,
      y: rect.bottom + 8,
    };
  } else {
    agentSwitchPosition.value = { x: e.clientX, y: e.clientY };
  }

  isAgentSwitchVisible.value = true;
};

const handleAgentSwitchSelect = async (agentId: string) => {
  isAgentSwitchVisible.value = false;
  await handleQuickSwitchAgent(agentId);
};

const { target, availableWidth } = useTitleBarSlot();
const inTitle = computed(
  () =>
    !!currentAgent.value &&
    settings.value.uiPreferences.titleBarActions &&
    availableWidth.value >= 220
);
const modelInTitle = computed(
  () => inTitle.value && availableWidth.value >= 380
);
const chatHeaderStyle = computed(() => {
  const opacity = settings.value.uiPreferences.headerBackgroundOpacity ?? 0.7;
  const blur = settings.value.uiPreferences.headerBlurIntensity ?? 12;

  return {
    "--_topbar-background": getBlendedBackgroundColor("--card-bg-rgb", opacity),
    "--_topbar-blur": `${blur}px`,
  };
});

defineExpose({ headerRef });
</script>

<template>
  <div
    class="chat-header chat-topbar"
    :class="{ 'detached-mode': props.isDetached }"
    :data-agent-in-title="inTitle"
    :data-model-in-title="modelInTitle"
    :style="chatHeaderStyle"
  >
    <!-- 悬浮窗手柄：非悬浮模式用于触发分离，悬浮模式用于拖动窗口 -->
    <ComponentHeader
      v-if="props.isDetached || settings.uiPreferences.enableDetachableHandle"
      ref="headerRef"
      id="llm-chat:chat-area"
      position="inline"
      :drag-mode="props.isDetached ? 'window' : 'detach'"
      show-actions
      :collapsible="false"
      :before-reattach="workspaceContext?.beforeReattach"
      class="detachable-handle chat-topbar-handle"
      @mousedown="emit('drag-start', $event)"
      @detach="emit('detach')"
    />

    <div class="agent-model-info chat-topbar-identity">
      <Teleport :to="target || 'body'" :disabled="!inTitle">
        <el-tooltip
          v-if="currentAgent"
          content="点击切换智能体，右键管理"
          :disabled="!!menuTarget || isAgentSwitchVisible"
          placement="bottom"
          :show-after="500"
        >
          <div
            ref="agentInfoRef"
            class="agent-info clickable chat-topbar-agent"
            :data-location="inTitle ? 'title' : 'chat'"
            @click.capture="handleAgentInfoClick"
            @contextmenu.prevent.stop="openAgentMenu"
          >
            <Avatar
              class="chat-topbar-agent-avatar"
              :src="agentAvatarSrc || ''"
              :alt="currentAgent.displayName || currentAgent.name"
              :size="28"
              shape="square"
              :radius="6"
            />
            <span class="agent-name chat-topbar-agent-name">
              {{ currentAgent.displayName || currentAgent.name }}
            </span>
            <el-icon class="dropdown-icon" :size="12">
              <ChevronDown />
            </el-icon>
          </div>
        </el-tooltip>
      </Teleport>
      <ElDropdown
        v-if="currentAgent && menuTarget?.id === currentAgent.id"
        ref="agentMenu"
        virtual-triggering
        :virtual-ref="menuTarget"
        trigger="contextmenu"
        popper-class="chat-menu chat-topbar-agent-menu"
        placement="bottom-start"
        :show-arrow="false"
        @visible-change="!$event && (menuTarget = undefined)"
        @command="agentActions?.handleAgentAction($event, currentAgent)"
      >
        <template #dropdown>
          <AgentActionMenuItems
            :refreshing="
              !!agentActions?.refreshingAgentIds.has(currentAgent.id)
            "
            :has-update="presetUpdates.has(currentAgent.id)"
          />
        </template>
      </ElDropdown>
      <ChatAgentActionDialogs
        ref="agentActions"
        :edit-current="handleEditAgent"
      />
      <QuickAgentSwitch
        v-if="currentAgent"
        :visible="isAgentSwitchVisible"
        :agents="sortedAgents"
        :current-agent-id="currentAgent.id"
        :position="agentSwitchPosition"
        @select="handleAgentSwitchSelect"
        @edit="
          () => {
            isAgentSwitchVisible = false;
            handleEditAgent();
          }
        "
        @close="isAgentSwitchVisible = false"
      />

      <Teleport :to="target || 'body'" :disabled="!modelInTitle">
        <el-tooltip
          v-if="currentAgent && settings.uiPreferences.showModelSelector"
          :content="
            currentModel ? '点击选择模型' : '模型未选择或已失效，点击重新选择'
          "
          placement="bottom"
          :show-after="300"
        >
          <div
            :class="[
              'model-info chat-topbar-model',
              'clickable',
              { 'model-invalid': !currentModel },
            ]"
            :data-location="modelInTitle ? 'title' : 'chat'"
            @click="handleSelectModel"
          >
            <DynamicIcon
              v-if="currentModel"
              :src="modelIcon || ''"
              class="model-icon"
              :alt="currentModel?.name || currentModel?.id || ''"
            />
            <el-icon v-else class="model-icon-fallback" :size="16">
              <AlertCircle />
            </el-icon>
            <span class="model-name chat-topbar-model-name">
              {{
                currentModel
                  ? currentModel.name || currentModel.id
                  : "未选择模型"
              }}
            </span>
          </div>
        </el-tooltip>
      </Teleport>
      <el-tooltip
        v-if="effectiveUserProfile"
        :content="profileSource + ' · 点击编辑用户档案'"
        placement="bottom"
        :show-after="500"
      >
        <button
          type="button"
          class="user-profile-info chat-topbar-profile"
          :aria-label="profileSource + '：' + effectiveUserProfile.name"
          @click="handleEditUserProfile"
        >
          <span class="profile-name chat-topbar-profile-name">
            {{ effectiveUserProfile.displayName || effectiveUserProfile.name }}
          </span>
          <Avatar
            class="chat-topbar-profile-avatar"
            :src="userProfileAvatarSrc || ''"
            :alt="effectiveUserProfile.displayName || effectiveUserProfile.name"
            :size="28"
            shape="square"
            :radius="4"
          />
        </button>
      </el-tooltip>
      <button
        v-else
        class="user-profile-info chat-topbar-profile"
        type="button"
        aria-label="新建用户档案"
        title="新建用户档案"
        @click="creatingProfile = true"
      >
        <UserRoundPlus :size="17" /><span
          class="profile-name chat-topbar-profile-name"
          >新建档案</span
        >
      </button>
      <CreateUserProfileDialog
        v-if="creatingProfile"
        v-model:visible="creatingProfile"
        activate
      />
    </div>

    <div class="header-actions chat-topbar-actions">
      <ViewModeSwitcher />

      <el-tooltip content="聊天设置" placement="bottom" :show-after="500">
        <button
          type="button"
          aria-label="聊天设置"
          class="header-action-button chat-topbar-settings"
          @click="showChatSettings = true"
        >
          <el-icon :size="18">
            <Settings2 />
          </el-icon>
        </button>
      </el-tooltip>
      <el-tooltip content="功能区" placement="bottom" :show-after="500">
        <button
          type="button"
          class="header-action-button chat-topbar-pane"
          aria-label="功能区"
          :aria-expanded="paneExpanded"
          @click="togglePane"
        >
          <PanelRight :size="18" />
        </button>
      </el-tooltip>
    </div>
  </div>
</template>

<style scoped>
.module-slot .agent-info,
.module-slot .model-info {
  max-width: min(46%, 300px);
  margin: 0 3px;
  height: 30px;
}
.module-slot .agent-info:only-child {
  max-width: min(100%, 300px);
}
.chat-header {
  position: var(--chat-topbar-position, absolute);
  flex: none;
  top: 0;
  left: 0;
  right: 0;
  z-index: 10;
  display: var(--chat-topbar-display, flex);
  grid-template: var(--chat-topbar-grid, none);
  align-items: center;
  gap: var(--chat-topbar-gap, 12px);
  padding: var(--chat-topbar-padding, 12px 12px 24px);
  min-height: var(--chat-topbar-min-height, 64px);
  background: var(--chat-topbar-bg, var(--_topbar-background));
  backdrop-filter: blur(var(--chat-topbar-blur, var(--_topbar-blur)));
  mask-image: var(
    --chat-topbar-mask,
    linear-gradient(to bottom, black 60%, transparent 100%)
  );
}

.chat-topbar-handle {
  grid-area: handle;
}
.chat-topbar-agent {
  grid-area: agent;
}
.chat-topbar-model {
  grid-area: model;
}
.chat-topbar-profile {
  grid-area: profile;
}
.chat-topbar-settings {
  grid-area: settings;
}
.chat-topbar-pane {
  grid-area: pane;
}

.chat-header.detached-mode {
  -webkit-app-region: drag;
}

.chat-header.detached-mode .detachable-handle,
.chat-header.detached-mode .agent-model-info {
  -webkit-app-region: no-drag;
}

.agent-model-info {
  grid-area: identity;
  flex: 1 1 auto;
  display: var(--chat-topbar-groups, flex);
  align-items: center;
  min-width: 0;
}

.header-actions {
  grid-area: actions;
  flex: 0 0 auto;
  display: var(--chat-topbar-groups, flex);
  align-items: center;
  min-width: 0;
  justify-content: flex-end;
}

.agent-info,
.model-info,
.user-profile-info {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex-shrink: 1;
}

.agent-info.clickable,
.model-info.clickable,
.user-profile-info {
  height: 32px;
  padding: 0 var(--chip-padding, 8px);
  display: flex;
  align-items: center;
  border-radius: 6px;
  cursor: pointer;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease;
  -webkit-app-region: no-drag;
  border: 1px solid transparent;
  box-sizing: border-box;
}

/* Leave room for each icon even when a long neighboring label shrinks. */
.agent-info {
  min-width: calc(44px + 2 * var(--chip-padding, 8px));
}
.model-info {
  min-width: calc(22px + 2 * var(--chip-padding, 8px));
}
.user-profile-info {
  color: var(--text-color);
  background: transparent;
  font: inherit;
  margin-inline-start: auto;
  min-width: calc(30px + 2 * var(--chip-padding, 8px));
}
.model-name {
  display: var(--chat-topbar-model-label, var(--_show-model, block));
}
.profile-name {
  display: var(--chat-topbar-profile-label, var(--_show-profile, block));
}
.agent-name {
  display: var(--chat-topbar-agent-label, var(--_show-agent, block));
}
/* 标题栏中的身份字段已移出此容器，由标题栏自己的宽度决定展示。 */
@container chat-content (max-width: 560px) {
  .chat-topbar .model-name {
    --_show-model: none;
  }
}
@container chat-content (max-width: 420px) {
  .chat-header {
    --chip-padding: 2px;
    gap: var(--chat-topbar-gap, 4px);
    padding-inline: var(--chat-topbar-compact-inset, 4px);
  }
  .profile-name {
    --_show-profile: none;
  }
}
@container chat-content (max-width: 300px) {
  .chat-header {
    flex-wrap: wrap;
    row-gap: 2px;
  }
  .chat-topbar .agent-name {
    --_show-agent: none;
  }
  .agent-model-info {
    min-width: min-content;
  }
  .header-actions {
    margin-inline-start: auto;
  }
}

.agent-info.clickable:hover,
.model-info.clickable:hover,
.user-profile-info:hover {
  border: 1px solid var(--primary-color);
}

.agent-info.clickable:active,
.model-info.clickable:active,
.user-profile-info:active {
  background-color: var(--el-fill-color);
}

.model-info.model-invalid {
  color: var(--el-color-warning);
  border: 1px dashed var(--el-color-warning-light-5);
  background-color: rgba(var(--el-color-warning-rgb), 0.05);
}

.model-info.model-invalid:hover {
  border-color: var(--el-color-warning);
  background-color: rgba(var(--el-color-warning-rgb), 0.1);
}

.model-icon-fallback {
  color: var(--el-color-warning);
  flex-shrink: 0;
}

.header-action-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  margin-left: 4px;
  padding: 0;
  appearance: none;
  background: transparent;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.2s ease;
  -webkit-app-region: no-drag;
  color: var(--text-color-secondary);
  border: 1px solid transparent;
  flex-shrink: 0;
}

.header-action-button:hover {
  background-color: var(--el-fill-color-light);
  color: var(--primary-color);
  border-color: var(--primary-color-light, var(--border-color));
}

.header-action-button:active {
  background-color: var(--el-fill-color);
}

.dropdown-icon {
  color: var(--text-color-secondary);
  opacity: 0.5;
  transition: all 0.2s ease;
  margin-left: -2px;
}

.agent-info:hover .dropdown-icon {
  opacity: 1;
  color: var(--primary-color);
}

.agent-name,
.profile-name {
  min-width: 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-color);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.model-name {
  flex: 1;
  flex-shrink: 5;
  min-width: 0;
  font-size: 13px;
  color: var(--text-color-light);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.model-icon {
  width: 20px;
  height: 20px;
  object-fit: contain;
  flex-shrink: 0;
}

.agent-info :deep(.avatar-container),
.user-profile-info :deep(.avatar-container) {
  flex-shrink: 0;
}

.detachable-handle {
  flex-shrink: 0;
  padding: 0;
  border: none;
  background: transparent;
  cursor: move;
  border-radius: 0;
}
</style>
