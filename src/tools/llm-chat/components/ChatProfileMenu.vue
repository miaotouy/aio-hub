<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import {
  Check,
  Globe,
  Images,
  Pencil,
  UserRoundPlus,
  UsersRound,
} from "lucide-vue-next";
import Avatar from "@/components/common/Avatar.vue";
import { resolveProfileAvatarPath } from "@/tools/user-profile-manager/utils/profileAssetUtils";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
import { useUserProfileStore } from "../stores/userProfileStore";
import { useChatAreaContext } from "../composables/useChatAreaContext";
import { useChatParameterActions } from "../composables/ui/useChatParameterActions";

defineEmits<{ create: []; manage: [] }>();
const {
  currentAgent: agent,
  effectiveUserProfile: active,
  handleEditUserProfile,
} = useChatAreaContext();
const profiles = useUserProfileStore();
const { updateAgent } = useChatParameterActions();
const errors = createModuleErrorHandler("ChatProfileMenu");
async function bind(userProfileId: string | null) {
  if (!agent.value || (agent.value.userProfileId || null) === userProfileId)
    return;
  try {
    await updateAgent(agent.value.id, { userProfileId });
  } catch (error) {
    errors.error(error, "更改智能体绑定的档案失败");
  }
}
async function selectGlobal(id: string) {
  try {
    await profiles.selectGlobalProfile(id);
    profiles.updateLastUsed(id);
    customMessage.success("已设为全局档案");
  } catch (error) {
    errors.error(error, "切换全局档案失败");
  }
}
</script>
<template>
  <el-dropdown-menu>
    <template v-if="active">
      <el-dropdown-item @click="handleEditUserProfile()"
        ><el-icon><Pencil /></el-icon>编辑用户档案…</el-dropdown-item
      >
      <el-dropdown-item @click="handleEditUserProfile('assets')"
        ><el-icon><Images /></el-icon>我的资产…</el-dropdown-item
      >
      <el-dropdown-item
        v-if="active.enabled !== false && active.id !== profiles.globalProfileId"
        @click="selectGlobal(active.id)"
        ><el-icon><Globe /></el-icon>将当前档案设为全局</el-dropdown-item
      >
    </template>
    <el-dropdown-item :divided="!!active" @click="$emit('create')"
      ><el-icon><UserRoundPlus /></el-icon>新建档案…</el-dropdown-item
    >
    <el-dropdown-item @click="$emit('manage')"
      ><el-icon><UsersRound /></el-icon>管理用户档案…</el-dropdown-item
    >
    <template v-if="agent || profiles.enabledProfiles.length">
      <li role="presentation" class="scope">
        {{ agent ? "当前智能体的档案绑定" : "切换全局档案" }}
      </li>
      <el-dropdown-item v-if="agent" @click="bind(null)">
        <el-icon><Globe /></el-icon
        ><span class="profile-option"
          >跟随全局 ·
          {{
            profiles.globalProfile?.displayName ||
            profiles.globalProfile?.name ||
            "无"
          }}</span
        >
        <Check
          v-if="!agent.userProfileId"
          class="selected"
          :size="16"
          aria-label="已选"
        />
      </el-dropdown-item>
      <el-dropdown-item
        v-for="p in profiles.enabledProfiles"
        :key="p.id"
        @click="agent ? bind(p.id) : selectGlobal(p.id)"
      >
        <Avatar
          :src="resolveProfileAvatarPath(p) || ''"
          :alt="p.displayName || p.name"
          :size="20"
          shape="square"
          :radius="4"
        />
        <span class="profile-option" :title="p.name">{{
          p.displayName || p.name
        }}</span>
        <Check
          v-if="
            p.id === (agent ? agent.userProfileId : profiles.globalProfileId)
          "
          class="selected"
          :size="16"
          aria-label="已选"
        />
      </el-dropdown-item>
    </template>
  </el-dropdown-menu>
</template>
<style scoped>
.scope {
  margin-top: 5px;
  border-top: var(--border-width) solid var(--border-color);
  padding: 10px 16px 4px;
  font-size: 12px;
  color: var(--text-color-secondary);
  list-style: none;
}
.profile-option {
  max-width: min(230px, calc(100vw - 122px));
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  margin-inline: 6px 12px;
}
.selected {
  color: var(--primary-color);
  margin-left: auto;
  flex: none;
}
</style>
