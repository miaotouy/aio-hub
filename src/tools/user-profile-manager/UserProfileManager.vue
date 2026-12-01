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

<template>
  <div class="user-profile-settings-page">
    <!-- 加载状态 -->
    <div v-if="isLoading" class="loading-state">
      <el-icon class="is-loading" :size="32">
        <RefreshLeft />
      </el-icon>
      <p>加载用户档案中...</p>
    </div>

    <el-alert
      v-if="userProfileStore.issues.length"
      type="warning"
      :closable="false"
      :title="userProfileStore.issues.map((issue) => issue.message).join('；')"
    />
    <div v-if="!isLoading" class="settings-layout">
      <!-- 左侧：档案列表 -->
      <ProfileSidebar
        title="用户档案"
        :profiles="profiles"
        :selected-id="selectedProfileId"
        :sortable="false"
        @select="selectProfile"
        @add="handleAddClick"
        @toggle="handleToggle"
      >
        <template #item="{ profile }">
          <Avatar
            :src="getAvatarSrc(profile) || ''"
            :alt="profile.name"
            :size="40"
            class="profile-icon"
          />
          <div class="profile-info">
            <div class="profile-name">
              {{ profile.displayName || profile.name }}
            </div>
            <div class="profile-description" v-if="profile.content">
              {{
                profile.content.length > 40
                  ? profile.content.substring(0, 40) + "..."
                  : profile.content
              }}
            </div>
            <div class="profile-meta">
              创建于 {{ formatDate(profile.createdAt) }}
            </div>
          </div>
        </template>
      </ProfileSidebar>

      <!-- 右侧：档案编辑 -->
      <ProfileEditor
        v-if="selectedProfile"
        :title="selectedProfile.name"
        :show-save="false"
        @delete="handleDelete"
      >
        <template #extra-actions>
          <el-button size="small" @click="handleSaveDraft">保存</el-button>
          <el-button size="small" :icon="RefreshLeft" @click="handleRefreshFile"
            >刷新配置</el-button
          >
          <el-button
            size="small"
            :icon="FolderOpened"
            @click="handleOpenDirectory"
          >
            打开目录
          </el-button>
        </template>
        <template #header-actions>
          <Avatar
            v-if="editForm.icon"
            :src="getAvatarSrc(editForm) || ''"
            :alt="editForm.name"
            :size="32"
            class="profile-editor-icon"
          />
        </template>

        <UserProfileForm
          v-model="editForm as any"
          :profile-id="editForm.id"
          :show-upload="true"
          :show-clear="true"
          :show-metadata="true"
        />
      </ProfileEditor>

      <!-- 空状态 -->
      <div v-else class="empty-state">
        <p>请选择或创建一个用户档案</p>
      </div>
    </div>

    <!-- 创建用户档案对话框 -->
    <CreateUserProfileDialog
      :visible="showCreateDialog"
      @update:visible="showCreateDialog = $event"
      @create="handleCreateProfile"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from "vue";
import { ElMessageBox } from "element-plus";
import { RefreshLeft, FolderOpened } from "@element-plus/icons-vue";
import { invoke } from "@/platform/native/core";
import { customMessage } from "@/utils/customMessage";
import { useUserProfileStore } from "./stores/userProfileStore";
import type { UserProfile } from "../../shared/user-profiles/types";
import Avatar from "@/components/common/Avatar.vue";
import ProfileSidebar from "@/views/Settings/shared/ProfileSidebar.vue";
import ProfileEditor from "@/views/Settings/shared/ProfileEditor.vue";
import CreateUserProfileDialog from "./components/user-profile/CreateUserProfileDialog.vue";
import UserProfileForm from "./components/user-profile/UserProfileForm.vue";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { resolveProfileAvatarPath } from "./utils/profileAssetUtils";
import { useUserProfileStorage } from "./composables/storage/useUserProfileStorage";

const logger = createModuleLogger("UserProfileManager");
const errorHandler = createModuleErrorHandler("UserProfileManager");
const userProfileStore = useUserProfileStore();

// 加载状态
const isLoading = ref(true);

// 对话框状态
const showCreateDialog = ref(false);

// 防抖保存的计时器
let saveTimer: ReturnType<typeof setTimeout> | null = null;

// 当前选中的档案
const selectedProfileId = ref<string | null>(null);

// 编辑表单
const editForm = ref<UserProfile>({
  id: "",
  name: "",
  displayName: "",
  icon: "",
  content: "",
  createdAt: "",
});

// 转换为 ProfileSidebar 所需的格式
const profiles = computed(() => {
  return userProfileStore.sortedProfiles.map((profile) => ({
    ...profile,
    enabled: profile.enabled ?? true, // 使用档案自己的启用状态，默认为 true
  }));
});

const getAvatarSrc = (profile: UserProfile) => {
  return resolveProfileAvatarPath(profile);
};

// 计算当前选中的档案
const selectedProfile = computed(() => {
  if (!selectedProfileId.value) return null;
  return (
    userProfileStore.profiles.find((p) => p.id === selectedProfileId.value) ||
    null
  );
});

// 选择档案
const editorDrafts = new Map<string, UserProfile>();
let selecting = false;
const selectProfile = (profileId: string) => {
  void flushAutosave();
  selecting = true;
  selectedProfileId.value = profileId;

  const profile = userProfileStore.profiles.find((p) => p.id === profileId);
  if (profile) {
    editForm.value =
      editorDrafts.get(profileId) ?? JSON.parse(JSON.stringify(profile));
    editorDrafts.set(profileId, editForm.value);
    if (!editForm.value.icon) {
      editForm.value.icon = "";
    }
  }
  selecting = false;
};

// 新建档案 - 显示创建对话框
const handleAddClick = () => {
  showCreateDialog.value = true;
};

// 保存完成后更新投影；编辑中的对象继续携带自己的版本。
const handleCreateProfile = async (data: {
  name: string;
  displayName?: string;
  content: string;
  icon?: string;
}) => {
  try {
    const id = await userProfileStore.createProfile(
      data.name,
      data.content,
      data
    );
    selectProfile(id);
    customMessage.success("档案创建成功");
  } catch (error) {
    errorHandler.error(error, "创建用户档案失败");
  }
};
let pendingDraft: UserProfile | null = null;
async function saveCurrentProfile(draft: UserProfile) {
  if (!draft.name.trim() || !draft.content?.trim()) return false;
  try {
    await userProfileStore.saveProfileDraft(draft);
    return true;
  } catch (error) {
    errorHandler.error(error, "保存档案失败，请保留草稿并重试");
    return false;
  }
}
async function flushAutosave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const draft = pendingDraft;
  pendingDraft = null;
  return draft ? await saveCurrentProfile(draft) : true;
}
watch(
  () => {
    const { repositoryRevision: _revision, ...fields } = editForm.value;
    return JSON.stringify(fields);
  },
  () => {
    if (selecting || !selectedProfileId.value) return;
    if (saveTimer) clearTimeout(saveTimer);
    pendingDraft = editForm.value;
    saveTimer = setTimeout(() => {
      void flushAutosave();
    }, 1000);
  },
  { flush: "sync" }
);
onBeforeUnmount(() => {
  void flushAutosave();
});
const handleSaveDraft = () => {
  if (pendingDraft === editForm.value) {
    pendingDraft = null;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }
  return saveCurrentProfile(editForm.value);
};
const handleRefreshFile = async () => {
  try {
    await ElMessageBox.confirm(
      "将从配置文件重新读取档案，当前编辑内容会被替换。请先复制需要保留的草稿。",
      "刷新档案配置",
      { lockScroll: false, type: "warning" }
    );
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    pendingDraft = null;
    await userProfileStore.loadProfiles(true);
    const accepted = userProfileStore.getProfileById(editForm.value.id);
    if (!accepted) throw new Error("用户档案已删除，请重新选择");
    const profile = await userProfileStore.refreshProfileFromFile(accepted);
    if (profile) {
      selecting = true;
      editForm.value = profile;
      editorDrafts.set(profile.id, profile);
      selecting = false;
    }
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      errorHandler.error(error, "刷新配置失败，请保留当前草稿");
  }
};

// 删除档案
const handleDelete = async () => {
  if (!selectedProfile.value) return;

  try {
    await ElMessageBox.confirm(
      `确定要删除用户档案 "${selectedProfile.value.name}" 吗？配置与头像保留在应用数据目录，可从备份恢复。`,
      "删除确认",
      {
        confirmButtonText: "确定",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );

    if (!(await flushAutosave())) return;
    const deletingId = selectedProfile.value.id;
    await userProfileStore.deleteProfile(deletingId);
    editorDrafts.delete(deletingId);
    selectedProfileId.value = userProfileStore.profiles[0]?.id || null;
    if (selectedProfileId.value) {
      selectProfile(selectedProfileId.value);
    }
    customMessage.success("删除成功");
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      errorHandler.error(error, "删除用户档案失败");
  }
};

// 切换启用状态
const handleToggle = async (profile: { id: string }) => {
  try {
    const draft =
      editorDrafts.get(profile.id) ??
      JSON.parse(JSON.stringify(userProfileStore.getProfileById(profile.id)));
    if (!draft) return;
    selecting = true;
    draft.enabled = draft.enabled === false;
    selecting = false;
    if (pendingDraft === draft) {
      pendingDraft = null;
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
    }
    await saveCurrentProfile(draft);
  } catch (error) {
    errorHandler.error(error, "切换档案状态失败");
  }
};

// 打开档案目录并选中配置文件
const handleOpenDirectory = async () => {
  if (!selectedProfileId.value) return;
  try {
    const { getProfileConfigPath } = useUserProfileStorage();
    const configPath = await getProfileConfigPath(selectedProfileId.value);
    await invoke("open_file_directory", { filePath: configPath });
  } catch (error) {
    errorHandler.error(error, "打开目录失败");
  }
};

// 格式化日期（简短格式）
const formatDate = (dateStr: string) => {
  const date = new Date(dateStr);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));

  if (days === 0) {
    return "今天";
  } else if (days === 1) {
    return "昨天";
  } else if (days < 7) {
    return `${days} 天前`;
  } else {
    return date.toLocaleDateString("zh-CN");
  }
};

// 组件挂载时加载用户档案
onMounted(async () => {
  try {
    isLoading.value = true;
    logger.info("开始加载用户档案");

    await userProfileStore.loadProfiles();

    logger.info("用户档案加载完成", {
      profileCount: userProfileStore.profiles.length,
    });

    // 如果有档案，自动选中第一个（使用排序后的列表，即最近使用的档案）
    if (
      userProfileStore.sortedProfiles.length > 0 &&
      !selectedProfileId.value
    ) {
      selectedProfileId.value = userProfileStore.sortedProfiles[0].id;
      selectProfile(selectedProfileId.value);
    }
  } catch (error) {
    errorHandler.error(error, "加载用户档案失败");
  } finally {
    isLoading.value = false;
  }
});
</script>

<style scoped>
.user-profile-settings-page {
  height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.loading-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  color: var(--text-color-secondary);
}

.loading-state .el-icon {
  color: var(--primary-color);
}

.loading-state p {
  margin: 0;
  font-size: 14px;
}
.settings-layout {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  height: 100%;
}

.profile-icon {
  flex-shrink: 0;
  border-radius: 4px;
}

.profile-info {
  flex: 1;
  min-width: 0;
}

.profile-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
}

.profile-description {
  font-size: 12px;
  color: var(--text-color-secondary);
  margin-top: 4px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  word-break: break-word;
}

.profile-meta {
  font-size: 11px;
  color: var(--text-color-tertiary);
  margin-top: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.profile-editor-icon {
  border-radius: 4px;
  margin-right: 12px;
}

.empty-state {
  background: var(--card-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-color-secondary);
  flex: 1;
  backdrop-filter: blur(var(--ui-blur));
}
.settings-layout > :deep(.profile-sidebar),
.settings-layout > :deep(.profile-editor) {
  border: none;
  border-radius: 0;
  background: transparent;
  backdrop-filter: none;
  min-width: 0;
  min-height: 0;
}

.settings-layout > :deep(.profile-sidebar) {
  border-right: var(--border-width) solid var(--border-color);
}

.settings-layout :deep(.sidebar-header),
.settings-layout :deep(.sidebar-content),
.settings-layout :deep(.editor-header),
.settings-layout :deep(.editor-body) {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
</style>
