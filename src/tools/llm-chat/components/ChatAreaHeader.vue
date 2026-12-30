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
import { useAppearanceAvatar } from "@/appearance/avatar";
const stateAvatar = useAppearanceAvatar("topbar");
import AppearanceSlot from "@/appearance/AppearanceSlot.vue";
import {
  computed,
  defineAsyncComponent,
  inject,
  nextTick,
  ref,
  shallowRef,
  watch,
} from "vue";
import {
  ElTooltip,
  ElIcon,
  ElDropdown,
  type DropdownInstance,
} from "element-plus";
import {
  Palette,
  Check,
  UserRoundPlus,
  AlertCircle,
  UsersRound,
  MessageCirclePlus,
} from "lucide-vue-next";
import { useIdentityTrigger } from "./useIdentityTrigger";
import ChatProfileMenu from "./ChatProfileMenu.vue";
import { useLlmChatStore } from "../stores/llmChatStore";
import CreateUserProfileDialog from "@/tools/user-profile-manager/components/user-profile/CreateUserProfileDialog.vue";
import { useChatTopbarLayout } from "../composables/ui/useChatAreaLayout";
import ComponentHeader from "@/components/ComponentHeader.vue";
import Avatar from "@/components/common/Avatar.vue";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import { useThemeAppearance } from "@/composables/useThemeAppearance";
import { useChatSettings } from "../composables/settings/useChatSettings";
import { useChatAreaContext } from "../composables/useChatAreaContext";
import ChatTopbarActions from "./ChatTopbarActions.vue";
import ChatAgentActionDialogs from "./ChatAgentActionDialogs.vue";
import AgentActionMenuItems from "@/tools/agent-manager/components/management/AgentActionMenuItems.vue";
import { useAgentPresetUpdates } from "@/tools/agent-manager/composables/useAgentPresetUpdates";
import QuickAgentSwitch from "@/tools/agent-manager/components/selectors/QuickAgentSwitch.vue";
import { useChatWorkspace } from "../composables/ui/useChatWorkspace";
import { CHAT_WORKSPACE_CONTEXT } from "../types/workspaceContext";
import type { AgentManagementAction } from "@/tools/agent-manager/composables/useAgentManagementActions";
import { useChatParameterActions } from "../composables/ui/useChatParameterActions";
import { createModuleErrorHandler } from "@/utils/errorHandler";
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
  showEditAgentDialog,
  showEditProfileDialog,
  showChatSettings,
  handleEditAgent,
  handleSelectModel,
  handleQuickSwitchAgent,
  handleEditUserProfile,
} = context;

const chat = useLlmChatStore();
const ProfileManagerDialog = defineAsyncComponent(
  () =>
    import("@/tools/user-profile-manager/components/UserProfileManagerDialog.vue")
);
const managingProfiles = ref(false);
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
const menu = ref<DropdownInstance>();
const { selectAppearance } = useChatParameterActions();
const errors = createModuleErrorHandler("ChatAreaHeader");
const appearances = computed(() => {
  const book = currentAgent.value?.chatAppearance;
  return book && !book.disabled && book.profiles?.length > 1
    ? book.profiles
    : [];
});
async function menuAction(
  command:
    | AgentManagementAction
    | "pick"
    | "new-chat"
    | "edit-appearance"
    | { profileId: string }
) {
  const agent = currentAgent.value;
  if (!agent) return;
  if (command === "pick") {
    const rect = agentInfoRef.value?.getBoundingClientRect();
    if (!rect) return;
    agentSwitchPosition.value = { x: rect.left, y: rect.bottom + 8 };
    isAgentSwitchVisible.value = true;
    return;
  }
  if (command === "new-chat") {
    try {
      await chat.beginNewSession(agent.id);
    } catch (error) {
      errors.error(error, "新建会话失败");
    }
    return;
  }
  if (command === "edit-appearance")
    return handleEditAgent({ sectionId: "interaction.appearance" });
  if (typeof command === "string")
    return agentActions.value?.handleAgentAction(command, agent);
  if (command.profileId === agent.chatAppearance?.activeId) return;
  try {
    await selectAppearance(agent.id, command.profileId);
  } catch (error) {
    errors.error(error, "切换外观失败");
  }
}
type Side = "agent" | "profile";
const menuTarget = shallowRef<{
  side: Side;
  getBoundingClientRect: () => DOMRect;
}>();
function closeMenu() {
  menuTarget.value = undefined;
}
function closePopups() {
  closeMenu();
  isAgentSwitchVisible.value = false;
}
watch(
  [() => currentAgent.value?.id, () => effectiveUserProfile.value?.id],
  closePopups
);
async function openMenu(side: Side, button: HTMLElement) {
  if (!button.isConnected || menuTarget.value?.side === side) return;
  isAgentSwitchVisible.value = false;
  menuTarget.value = {
    side,
    getBoundingClientRect: () => button.getBoundingClientRect(),
  };
  await nextTick();
  menu.value?.handleOpen();
}
const agentTrigger = useIdentityTrigger(
  () => {
    closePopups();
    handleEditAgent();
  },
  (button) => openMenu("agent", button)
);
const profileTrigger = useIdentityTrigger(
  () => {
    closePopups();
    if (effectiveUserProfile.value) handleEditUserProfile();
    else creatingProfile.value = true;
  },
  (button) => openMenu("profile", button)
);

const handleAgentSwitchSelect = async (agentId: string) => {
  isAgentSwitchVisible.value = false;
  await handleQuickSwitchAgent(agentId);
};

const { target, inTitle, modelInTitle, chatHeaderStyle } = useChatTopbarLayout(
  () => !!currentAgent.value
);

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
    <AppearanceSlot name="topbar.background" />
    <AppearanceSlot name="topbar.foreground" />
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
          content="点击编辑智能体，右键或长按打开菜单"
          :trigger-keys="[]"
          :disabled="
            !!menuTarget || isAgentSwitchVisible || showEditAgentDialog
          "
          placement="bottom"
          :show-after="500"
        >
          <button
            type="button"
            ref="agentInfoRef"
            class="agent-info clickable chat-topbar-agent"
            :data-location="inTitle ? 'title' : 'chat'"
            aria-haspopup="menu"
            :aria-expanded="menuTarget?.side === 'agent'"
            :aria-label="
              '智能体：' + (currentAgent.displayName || currentAgent.name)
            "
            v-on="agentTrigger"
          >
            <Avatar
              class="chat-topbar-agent-avatar"
              :src="stateAvatar || agentAvatarSrc || ''"
              :alt="currentAgent.displayName || currentAgent.name"
              :size="28"
              shape="square"
              :radius="6"
            />
            <span class="agent-name chat-topbar-agent-name">
              {{ currentAgent.displayName || currentAgent.name }}
            </span>
          </button>
        </el-tooltip>
      </Teleport>
      <ElDropdown
        v-if="currentAgent && menuTarget?.side === 'agent'"
        ref="menu"
        virtual-triggering
        :virtual-ref="menuTarget"
        :trigger="[]"
        :trigger-keys="[]"
        max-height="calc(100vh - 96px)"
        popper-class="chat-menu chat-topbar-agent-menu"
        placement="bottom-start"
        :show-arrow="false"
        @visible-change="!$event && closeMenu()"
        @command="menuAction"
      >
        <template #dropdown>
          <AgentActionMenuItems
            :refreshing="
              !!agentActions?.refreshingAgentIds.has(currentAgent.id)
            "
            :has-update="presetUpdates.has(currentAgent.id)"
          >
            <el-dropdown-item command="pick"
              ><el-icon><UsersRound /></el-icon>切换智能体…</el-dropdown-item
            >
            <el-dropdown-item command="new-chat"
              ><el-icon><MessageCirclePlus /></el-icon
              >另开会话</el-dropdown-item
            >
            <el-dropdown-item command="edit-appearance"
              ><el-icon><Palette /></el-icon>编辑聊天外观…</el-dropdown-item
            >
            <el-dropdown-item
              v-for="p in appearances"
              :key="p.id"
              :command="{ profileId: p.id }"
              ><el-icon
                ><Check
                  v-if="
                    p.id === currentAgent.chatAppearance?.activeId
                  " /></el-icon
              >{{ p.name }}</el-dropdown-item
            >
          </AgentActionMenuItems>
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
          <button
            type="button"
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
          </button>
        </el-tooltip>
      </Teleport>
      <el-tooltip
        :content="
          (effectiveUserProfile
            ? profileSource + ' · 点击编辑用户档案'
            : '点击新建用户档案') + '，右键或长按打开菜单'
        "
        :trigger-keys="[]"
        :disabled="
          !!menuTarget ||
          showEditProfileDialog ||
          creatingProfile ||
          managingProfiles
        "
        placement="bottom"
        :show-after="500"
      >
        <button
          type="button"
          class="user-profile-info chat-topbar-profile"
          :aria-label="
            effectiveUserProfile
              ? profileSource + '：' + effectiveUserProfile.name
              : '新建用户档案'
          "
          aria-haspopup="menu"
          :aria-expanded="menuTarget?.side === 'profile'"
          v-on="profileTrigger"
        >
          <UserRoundPlus v-if="!effectiveUserProfile" :size="17" />
          <span class="profile-name chat-topbar-profile-name">{{
            effectiveUserProfile?.displayName ||
            effectiveUserProfile?.name ||
            "新建档案"
          }}</span>
          <Avatar
            v-if="effectiveUserProfile"
            class="chat-topbar-profile-avatar"
            :src="userProfileAvatarSrc || ''"
            :alt="effectiveUserProfile.displayName || effectiveUserProfile.name"
            :size="28"
            shape="square"
            :radius="4"
          />
        </button>
      </el-tooltip>
      <ElDropdown
        v-if="menuTarget?.side === 'profile'"
        ref="menu"
        virtual-triggering
        :virtual-ref="menuTarget"
        :trigger="[]"
        :trigger-keys="[]"
        max-height="calc(100vh - 96px)"
        popper-class="chat-menu chat-topbar-profile-menu"
        placement="bottom-end"
        :show-arrow="false"
        @visible-change="!$event && closeMenu()"
      >
        <template #dropdown>
          <ChatProfileMenu
            @create="creatingProfile = true"
            @manage="managingProfiles = true"
          />
        </template>
      </ElDropdown>
      <ProfileManagerDialog
        v-if="managingProfiles"
        v-model:visible="managingProfiles"
      />
      <CreateUserProfileDialog
        v-if="creatingProfile"
        v-model:visible="creatingProfile"
        activate
      />
    </div>

    <ChatTopbarActions
      :pane-expanded="paneExpanded"
      @settings="showChatSettings = true"
      @toggle="togglePane"
    />
  </div>
</template>

<style scoped src="./chatTopbarLayout.css"></style>
<style scoped>
:where(button.agent-info, button.model-info) {
  font: inherit;
  color: inherit;
  background: transparent;
  text-align: start;
}
.module-slot .agent-info,
.module-slot .model-info {
  max-width: min(46%, 300px);
  margin: 0 3px;
  height: 30px;
}
.module-slot .agent-info:only-child {
  max-width: min(100%, 300px);
}
</style>
