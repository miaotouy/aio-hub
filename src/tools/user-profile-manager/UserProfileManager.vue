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

    <EditorConflictBar
      v-if="activeConflict && activeEditor"
      :key="editForm.id"
      :conflict="activeConflict"
      :busy="activeEditor.busy.value"
      @reload="resolveConflict('reload')"
      @keep="resolveConflict('keep')"
      @retry="resolveConflict('retry')"
    />
    <el-alert
      v-else-if="userProfileStore.issues.length"
      type="warning"
      :closable="false"
    >
      <template #title>
        <div v-for="issue in userProfileStore.issues" :key="issue.id">
          <template v-if="issue.code === 'USER_PROFILE_EXTERNAL_CHANGED'">
            「{{
              userProfileStore.getProfileById(issue.id)?.name
            }}」的配置文件已在外部修改
            <el-button size="small" @click="reviewFile(issue.id)"
              >查看改动</el-button
            >
          </template>
          <template v-else>{{ issue.message }}</template>
        </div>
      </template>
    </el-alert>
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
        <template #header-actions
          ><el-button
            size="small"
            :loading="transferring"
            @click="transfer('import')"
            >导入档案</el-button
          ></template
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
        :title="selectedProfile.displayName || selectedProfile.name"
        :show-save="false"
        @delete="handleDelete"
      >
        <template #extra-actions>
          <el-button
            size="small"
            :loading="transferring"
            :disabled="!!activeConflict || !editForm.name.trim()"
            @click="transfer('export')"
            >导出档案</el-button
          >
          <el-button
            size="small"
            :disabled="
              transferring ||
              selectedProfile.enabled === false ||
              userProfileStore.globalProfileId === editForm.id
            "
            @click="makeGlobal"
            >{{
              userProfileStore.globalProfileId === editForm.id
                ? "全局默认"
                : "设为全局"
            }}</el-button
          >
          <el-button
            size="small"
            :disabled="!!activeConflict || !editForm.name.trim()"
            :loading="activeEditor?.busy.value"
            @click="handleSaveDraft"
            >保存</el-button
          >
          <el-button
            v-if="!activeConflict"
            size="small"
            :icon="RefreshLeft"
            @click="handleRefreshFile"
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
        <div
          class="profile-form-host"
          :inert="!!activeConflict && activeEditor?.busy.value"
        >
          <UserProfileForm
            :model-value="editForm"
            @update:model-value="updateDraft"
            :profile-id="editForm.id"
            :save-state="saveState"
          />
        </div>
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
      @created="selectProfile"
    />
  </div>
</template>

<script setup lang="ts">
import {
  ref,
  h,
  shallowReactive,
  shallowRef,
  computed,
  watch,
  onMounted,
  onBeforeUnmount,
} from "vue";
import {
  listMaterials,
  recycleDeletedProfileImages,
} from "@/services/imageLibrary";
import { open, save } from "@/platform/native/dialog";
import { writeFile } from "@/platform/native/fs";
import { BundleError, parseBundle } from "./utils/profileBundle";
import { editorCopy } from "@/utils/editorConflict";
import {
  readLimited,
  exportProfile,
  importProfile,
} from "./utils/profileTransfer";
import { ElMessageBox } from "element-plus";
import { RefreshLeft, FolderOpened } from "@element-plus/icons-vue";
import { invoke } from "@/platform/native/core";
import { customMessage } from "@/utils/customMessage";
import EditorConflictBar from "@/components/common/EditorConflictBar.vue";
import { createProfileEditor } from "./composables/useProfileEditor";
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
const editorDrafts = shallowReactive(
  new Map<string, ReturnType<typeof createProfileEditor>>()
);
const activeEditor = computed(() => editorDrafts.get(editForm.value.id));
const activeConflict = computed(() => activeEditor.value?.conflict.value);
async function resolveConflict(action: "keep" | "reload" | "retry") {
  const editor = activeEditor.value;
  if (!editor) return;
  if (action === "keep" && !editor.draft.name.trim()) {
    customMessage.warning("请填写称呼后再保存");
    return;
  }
  if (await editor.perform(action)) {
    saveFailures.delete(editor.draft.id);
    customMessage.success(
      action === "reload" ? "已加载最新档案" : "档案已保存"
    );
  }
}
let selecting = false;
function getEditorDraft(id: string): UserProfile | undefined {
  const existing = editorDrafts.get(id);
  if (existing) return existing.draft;
  const profile = userProfileStore.getProfileById(id);
  if (!profile) return;
  const editor = createProfileEditor(profile);
  editorDrafts.set(id, editor);
  return editor.draft;
}

// 表单每次输入都会发出新对象。保留当前草稿及其保存队列，版本只随保存回执更新。
function updateDraft({
  id,
  repositoryRevision: _revision,
  createdAt: _created,
  lastUsedAt: _used,
  enabled: _enabled,
  ...fields
}: Partial<UserProfile>) {
  if (id === editForm.value.id) Object.assign(editForm.value, fields);
}

const selectProfile = (profileId: string) => {
  const draft = getEditorDraft(profileId);
  if (!draft) return;
  void flushAutosave();
  selecting = true;
  selectedProfileId.value = profileId;
  editForm.value = draft;
  selecting = false;
};

function reviewFile(id: string) {
  if (selectedProfileId.value !== id) selectProfile(id);
  if (activeEditor.value?.draft.id === id && !activeConflict.value)
    void activeEditor.value.perform("preview");
}

// 新建档案 - 显示创建对话框
const transferring = ref(false);
async function makeGlobal() {
  const id = editForm.value.id;
  try {
    await ElMessageBox.confirm(
      "未单独指定用户的角色将使用「" +
        (editForm.value.displayName || editForm.value.name) +
        "」。",
      "设为全局默认",
      { lockScroll: false }
    );
    await userProfileStore.selectGlobalProfile(id);
    customMessage.success("全局用户已更新");
  } catch (e) {
    if (e !== "cancel" && e !== "close")
      errorHandler.error(e, "设置失败，请刷新后再试");
  }
}
async function transfer(mode: "import" | "export") {
  if (transferring.value) return;
  transferring.value = true;
  const filters = [{ name: "用户档案包", extensions: ["json"] }];
  try {
    if (mode === "import") {
      const path = await open({ filters, multiple: false });
      if (typeof path !== "string") return;
      const pkg = await parseBundle(await readLimited(path));
      await ElMessageBox.confirm(
        "「" +
          (pkg.profile.displayName || pkg.profile.name) +
          "」 · " +
          pkg.images.length +
          " 张图片 · " +
          pkg.packs.length +
          " 组表情。新建独立副本，保留当前全局选择。请只导入信任的档案。",
        "导入用户档案",
        { confirmButtonText: "新建副本", lockScroll: false }
      );
      selectProfile(await importProfile(pkg, userProfileStore));
      customMessage.success("已导入用户档案");
    } else {
      const draft = editorCopy(editForm.value);
      await ElMessageBox.confirm(
        "导出「" +
          (draft.displayName || draft.name) +
          "」当前草稿的称呼、正文、头像、全部个人图库、立绘与自有表情。文件未加密。历史头像、外部图库、样式、正则、世界书与快捷操作关联留在本机。",
        "导出用户档案",
        { confirmButtonText: "选择位置", lockScroll: false }
      );
      const path = await save({ filters, defaultPath: "user.profile.json" });
      if (!path) return;
      // 固定和选封面单独写入 Store，选完位置再按原档案 ID 取最新回执。
      const current = userProfileStore.getProfileById(draft.id);
      if (!current) throw new BundleError("档案已移除，请重新选择");
      draft.stickerPacks = editorCopy(current.stickerPacks ?? []);
      await writeFile(path, await exportProfile(draft), { createNew: true });
      customMessage.success("已导出用户档案");
    }
  } catch (e) {
    if (e !== "cancel" && e !== "close")
      customMessage.error(
        e instanceof BundleError
          ? e.message
          : mode === "import"
            ? "导入失败，请检查档案包与图片格式"
            : "导出失败，请检查图片和路径，使用新文件名"
      );
  } finally {
    transferring.value = false;
  }
}
const handleAddClick = () => {
  showCreateDialog.value = true;
};

// 保存完成后更新投影；编辑中的对象继续携带自己的版本。
const pendingDraft = shallowRef<UserProfile | null>(null);
const saveFailures = shallowReactive(new Set<string>());
const saveState = computed(() => {
  if (activeConflict.value) return "待处理保存冲突";
  if (activeEditor.value?.busy.value) return "保存中…";
  if (!editForm.value.name.trim()) return "请填写聊天称呼";
  if (pendingDraft.value === editForm.value) return "等待保存…";
  return saveFailures.has(editForm.value.id) ? "保存失败" : "已保存";
});
async function saveCurrentProfile(draft: UserProfile) {
  if (!draft.name.trim()) return false;
  const editor = editorDrafts.get(draft.id);
  if (!editor || editor.draft !== draft || editor.conflict.value) return false;
  const saved = await editor.perform("save");
  if (saved) saveFailures.delete(draft.id);
  else saveFailures.add(draft.id);
  if (!saved && editor.conflict.value && selectedProfileId.value !== draft.id)
    customMessage.warning(`「${draft.name}」有保存冲突，请切回该档案处理`);
  return saved;
}
async function flushAutosave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const draft = pendingDraft.value;
  pendingDraft.value = null;
  return draft ? await saveCurrentProfile(draft) : true;
}
watch(
  () => {
    const { repositoryRevision: _revision, ...fields } = editForm.value;
    return JSON.stringify(fields);
  },
  () => {
    if (
      selecting ||
      !selectedProfileId.value ||
      activeEditor.value?.applying ||
      activeConflict.value
    )
      return;
    if (saveTimer) clearTimeout(saveTimer);
    pendingDraft.value = editForm.value;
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
  if (pendingDraft.value === editForm.value) {
    pendingDraft.value = null;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }
  return saveCurrentProfile(editForm.value);
};
const handleRefreshFile = async () => {
  const id = editForm.value.id;
  try {
    await ElMessageBox.confirm(
      "将从配置文件重新读取档案，当前编辑内容会被替换。请先复制需要保留的草稿。",
      "刷新档案配置",
      { lockScroll: false, type: "warning" }
    );
    if (editForm.value.id !== id) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    pendingDraft.value = null;
    await userProfileStore.loadProfiles(true);
    const accepted = userProfileStore.getProfileById(id);
    if (!accepted) throw new Error("用户档案已删除，请重新选择");
    const profile = await userProfileStore.refreshProfileFromFile(accepted);
    if (profile) {
      selecting = true;
      const editor = createProfileEditor(profile);
      editorDrafts.set(profile.id, editor);
      saveFailures.delete(profile.id);
      if (selectedProfileId.value === profile.id) editForm.value = editor.draft;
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

  const { id: deletingId, name } = selectedProfile.value;
  const removeImages = ref(false);
  try {
    const images = await listMaterials({
      kind: "profile",
      id: deletingId,
    }).catch((error) => {
      errorHandler.handle(error, { showToUser: false });
      return null;
    });
    await ElMessageBox.confirm(
      h("div", [
        h("p", `删除用户档案「${name}」？配置与头像将保留在应用数据目录。`),
        images === null
          ? h("p", "读取图库失败，用户资产将保留。")
          : images.length
            ? h("label", [
                h("input", {
                  type: "checkbox",
                  onChange: (e: Event) =>
                    (removeImages.value = (
                      e.target as HTMLInputElement
                    ).checked),
                }),
                ` 同时将该档案的 ${images.length} 张图片移至最近删除`,
              ])
            : null,
      ]),
      "删除确认",
      {
        confirmButtonText: "确定",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );

    if (
      activeConflict.value ||
      !(await flushAutosave()) ||
      selectedProfile.value?.id !== deletingId
    )
      return;
    await userProfileStore.deleteProfile(deletingId);
    editorDrafts.delete(deletingId);
    saveFailures.delete(deletingId);
    selectedProfileId.value = userProfileStore.profiles[0]?.id || null;
    if (selectedProfileId.value) {
      selectProfile(selectedProfileId.value);
    }
    if (removeImages.value && images) {
      try {
        await recycleDeletedProfileImages(deletingId, images);
      } catch (error) {
        errorHandler.error(error, "档案已删除，图片回收失败，请检查用户资产");
        return;
      }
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
    const draft = getEditorDraft(profile.id);
    if (!draft) return;
    selecting = true;
    draft.enabled = draft.enabled === false;
    selecting = false;
    if (pendingDraft.value === draft) {
      pendingDraft.value = null;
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
.profile-form-host {
  height: 100%;
}
.user-profile-settings-page {
  container-type: inline-size;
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

.settings-layout :deep(.editor-title) {
  min-width: 0;
}
.settings-layout :deep(.editor-title h3) {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.settings-layout :deep(.editor-header .header-actions) {
  flex-shrink: 0;
}
.settings-layout :deep(.sidebar-header),
.settings-layout :deep(.sidebar-content),
.settings-layout :deep(.editor-header),
.settings-layout :deep(.editor-body) {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
@container (max-width: 820px) {
  .settings-layout {
    grid-template-columns: clamp(122px, 25%, 220px) minmax(0, 1fr);
  }
  .settings-layout :deep(.sidebar-header) {
    gap: 6px;
    padding: 10px 8px;
  }
  .settings-layout :deep(.sidebar-content) {
    padding: 4px;
  }
  .settings-layout :deep(.sidebar-item) {
    padding: 8px;
    gap: 6px;
  }
  .settings-layout :deep(.editor-header) {
    flex-wrap: wrap;
    gap: 8px;
    padding: 12px;
  }
  .settings-layout :deep(.editor-header .header-actions) {
    flex-wrap: wrap;
    max-width: 100%;
  }
  .settings-layout :deep(.editor-header .el-button) {
    margin-left: 0;
  }
  .settings-layout :deep(.editor-body) {
    padding: 12px;
  }
}
@container (max-width: 600px) {
  .profile-icon,
  .profile-meta {
    display: none;
  }
}
</style>
