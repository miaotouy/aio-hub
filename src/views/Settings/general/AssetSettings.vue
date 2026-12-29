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
import { computed, onMounted, reactive, ref } from "vue";
import { FolderOpened } from "@element-plus/icons-vue";
import { invoke } from "@/platform/native/core";
import { open as openDialog } from "@/platform/native/dialog";
import { isAbsolute, join, normalize } from "@/platform/native/path";
import { platform } from "@/platform/native/os";
import { useAppSettingsStore } from "@/stores/appSettingsStore";
import { resetAssetBasePathCache } from "@/composables/useAssetManager";
import { getAppConfigDir, getDefaultAppWorkDir } from "@/utils/appPath";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const errorHandler = createModuleErrorHandler("Settings/AssetSettings");
const appSettingsStore = useAppSettingsStore();
const defaultAssetPath = ref("");
const defaultToolPath = ref("");
const busy = ref(false);
type StorageKey = "customAssetPath" | "customToolWorkDir";
const drafts = reactive<Partial<Record<StorageKey, string>>>({});

const directories = computed(() =>
  (
    [
      {
        key: "customAssetPath",
        title: "资产存储目录",
        description:
          "保存新导入的附件、图片和文档。更改目录后，已有资产留在原处。",
        defaultPath: defaultAssetPath.value,
      },
      {
        key: "customToolWorkDir",
        title: "工具工作目录",
        description:
          "文件操作器和进程工具共用的全局工作区，自动加入文件操作器白名单。聊天会话各有独立工作区，随应用数据目录保存。更改目录后，已有文件留在原处。",
        defaultPath: defaultToolPath.value,
      },
    ] as const
  ).map((directory) => {
    const customPath = appSettingsStore.settings[directory.key] || "";
    return {
      ...directory,
      customPath,
      draftPath: drafts[directory.key] ?? customPath,
      currentPath: customPath || directory.defaultPath,
    };
  })
);

type StorageDirectory = (typeof directories.value)[number];

async function saveDirectory(key: StorageKey, path: string) {
  if ((appSettingsStore.settings[key] || "") !== path) {
    await appSettingsStore.saveNow({ [key]: path });
    if (key === "customAssetPath") resetAssetBasePathCache();
    customMessage.success(path ? "目录已更新" : "已恢复默认目录");
  }
  delete drafts[key];
}

async function selectDirectory(directory: StorageDirectory) {
  if (busy.value) return;
  busy.value = true;
  try {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: `选择${directory.title}`,
      defaultPath: directory.currentPath,
    });
    if (typeof selected === "string")
      await saveDirectory(directory.key, selected);
  } catch (error) {
    errorHandler.error(error, "更改目录失败");
  } finally {
    busy.value = false;
  }
}

async function applyDirectory(directory: StorageDirectory, input: string) {
  if (busy.value) return;
  busy.value = true;
  try {
    const path = input.trim().replace(/^"(.*)"$/, "$1");
    if (!path) {
      await saveDirectory(directory.key, "");
      return;
    }
    if (
      path.includes("\0") ||
      (platform() === "windows" && /^[\\/](?![\\/])/.test(path)) ||
      !(await isAbsolute(path))
    ) {
      customMessage.warning("请输入完整的绝对目录路径");
      return;
    }
    const target = await normalize(path);
    if (await invoke("path_exists", { path: target })) {
      if (!(await invoke("is_directory", { path: target }))) {
        customMessage.warning("该路径指向文件，请输入目录路径");
        return;
      }
    } else {
      await invoke("create_dir_force", { path: target });
    }
    await saveDirectory(directory.key, target);
  } catch (error) {
    errorHandler.error(error, "保存目录失败，请检查路径和访问权限");
  } finally {
    busy.value = false;
  }
}

async function openDirectory(directory: StorageDirectory) {
  try {
    if (!directory.customPath)
      await invoke("create_dir_force", { path: directory.currentPath });
    await invoke("open_file_directory", { filePath: directory.currentPath });
  } catch (error) {
    errorHandler.error(error, "打开目录失败");
  }
}

onMounted(async () => {
  try {
    [defaultAssetPath.value, defaultToolPath.value] = await Promise.all([
      getAppConfigDir().then((root) => join(root, "assets")),
      getDefaultAppWorkDir(),
    ]);
  } catch (error) {
    errorHandler.error(error, "加载默认目录失败");
  }
});
</script>

<template>
  <div class="storage-settings">
    <section
      v-for="directory in directories"
      :key="directory.key"
      class="storage-directory"
      :aria-labelledby="directory.key"
    >
      <h4 :id="directory.key" class="directory-title">{{ directory.title }}</h4>
      <p class="directory-description">{{ directory.description }}</p>

      <div class="directory-location default-location">
        <span class="location-label">默认目录</span>
        <p class="location-path">
          {{ directory.defaultPath || "目录暂不可用" }}
        </p>
      </div>

      <form
        class="directory-editor"
        @submit.prevent="applyDirectory(directory, directory.draftPath)"
      >
        <label :for="`${directory.key}-input`" class="location-label"
          >自定义目录</label
        >
        <div class="directory-row">
          <el-input
            :id="`${directory.key}-input`"
            class="directory-input"
            :model-value="directory.draftPath"
            :disabled="busy"
            placeholder="输入或粘贴路径，留空使用默认目录"
            @update:model-value="drafts[directory.key] = $event"
          />
          <div class="directory-actions">
            <el-button
              :icon="FolderOpened"
              :disabled="busy"
              @click="selectDirectory(directory)"
            >
              选择目录
            </el-button>
            <el-button
              type="primary"
              plain
              native-type="submit"
              :disabled="busy || directory.draftPath === directory.customPath"
            >
              保存
            </el-button>
            <el-button
              v-if="directory.customPath"
              text
              :disabled="busy"
              @click="applyDirectory(directory, '')"
            >
              恢复默认
            </el-button>
          </div>
        </div>
      </form>

      <div class="directory-row">
        <div class="directory-location">
          <span class="location-label">当前目录</span>
          <p class="location-path">
            {{ directory.currentPath || "目录暂不可用" }}
          </p>
        </div>
        <div class="directory-actions">
          <el-button
            :icon="FolderOpened"
            :disabled="busy || !directory.currentPath"
            @click="openDirectory(directory)"
          >
            打开目录
          </el-button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.storage-directory {
  padding: 12px 8px 20px;
}

.storage-directory + .storage-directory {
  padding-top: 20px;
  border-top: var(--border-width) solid var(--border-color);
}

.directory-title {
  margin: 0 0 6px;
  color: var(--text-color);
  font-size: 15px;
  font-weight: 600;
}

.directory-description,
.location-label {
  color: var(--text-color-secondary);
  font-size: 13px;
  line-height: 1.6;
}

.directory-description {
  margin: 0 0 16px;
}

.directory-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px 20px;
}

.default-location,
.directory-editor {
  margin-bottom: 14px;
}

.directory-editor .directory-row {
  gap: 8px;
  margin-top: 4px;
}

.directory-input {
  flex: 1 1 260px;
  min-width: 0;
}

.directory-location {
  flex: 1 1 240px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.location-path {
  margin: 3px 0 0;
  color: var(--text-color);
  line-height: 1.5;
}

.directory-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.directory-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>
