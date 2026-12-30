<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { useAppearanceAvatar } from "@/appearance/avatar";
const stateAvatar = useAppearanceAvatar("topbar");
import { computed } from "vue";
import { ChevronDown, UserRoundPlus } from "lucide-vue-next";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import { useChatTopbarLayout } from "@/tools/llm-chat/composables/ui/useChatAreaLayout";
import Avatar from "@/components/common/Avatar.vue";
import ComponentHeader from "@/components/ComponentHeader.vue";
import ChatTopbarActions from "@/tools/llm-chat/components/ChatTopbarActions.vue";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";
import type { AssetOwner } from "./session";
import AppearanceSlot from "./AppearanceSlot.vue";
const props = defineProps<{
  agent?: AssetOwner;
  pane: boolean;
  detached: boolean;
}>();
const name = computed(
  () => props.agent?.displayName || props.agent?.name || "白昼"
);
const { settings } = useChatSettings();
const { target, inTitle, modelInTitle, chatHeaderStyle } = useChatTopbarLayout(
  () => true
);
const prefs = computed(() => settings.value.uiPreferences);
</script>
<template>
  <div
    class="chat-header chat-topbar"
    :style="chatHeaderStyle"
    :data-agent-in-title="inTitle"
    :data-model-in-title="modelInTitle"
  >
    <AppearanceSlot name="topbar.background" /><AppearanceSlot
      name="topbar.foreground"
    />
    <ComponentHeader
      v-if="detached || prefs.enableDetachableHandle"
      inert
      position="inline"
      drag-mode="detach"
      :collapsible="false"
      class="detachable-handle chat-topbar-handle"
    />
    <div class="agent-model-info chat-topbar-identity" inert>
      <Teleport :to="target || 'body'" :disabled="!inTitle">
        <div
          class="agent-info clickable chat-topbar-agent"
          :data-location="inTitle ? 'title' : 'chat'"
        >
          <Avatar
            class="chat-topbar-agent-avatar"
            :src="stateAvatar || resolveAgentAvatarPath(agent) || '❄️'"
            :alt="name"
            :size="28"
            shape="square"
            :radius="6"
          />
          <span class="agent-name chat-topbar-agent-name">{{ name }}</span
          ><el-icon class="dropdown-icon" :size="12"><ChevronDown /></el-icon>
        </div>
      </Teleport>
      <Teleport :to="target || 'body'" :disabled="!modelInTitle">
        <div
          v-if="prefs.showModelSelector"
          class="model-info clickable chat-topbar-model"
          :data-location="modelInTitle ? 'title' : 'chat'"
        >
          <DynamicIcon class="model-icon" src="" alt="示例模型" /><span
            class="model-name chat-topbar-model-name"
            >示例模型</span
          >
        </div>
      </Teleport>
      <button type="button" class="user-profile-info chat-topbar-profile">
        <UserRoundPlus :size="17" /><span
          class="profile-name chat-topbar-profile-name"
          >新建档案</span
        >
      </button>
    </div>
    <ChatTopbarActions inert :pane-expanded="pane" />
  </div>
</template>
<style scoped src="../tools/llm-chat/components/chatTopbarLayout.css"></style>
<style scoped>
.chat-header {
  box-sizing: border-box;
  isolation: isolate;
}
</style>
