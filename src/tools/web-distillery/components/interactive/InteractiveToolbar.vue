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
import { ref, watch } from "vue";
import {
  RotateCw,
  Save,
  Cookie,
  Network,
  ExternalLink,
  HardDriveDownload,
} from "lucide-vue-next";
import { useWebDistilleryStore } from "../../stores/store";
import { openUrl } from "@/platform/native/opener";

defineProps<{ savingIdentity?: boolean }>();
const emit = defineEmits([
  "save",
  "open-cookie",
  "open-api",
  "load-url",
  "save-cookies",
]);
const store = useWebDistilleryStore();
const urlInput = ref(store.url);

const handleRefresh = () => {
  const url = urlInput.value.trim() || store.url;
  if (url) {
    emit("load-url", url);
  }
};

const handleGo = () => {
  const url = urlInput.value.trim();
  if (url) {
    emit("load-url", url);
  }
};

const openInBrowser = async () => {
  const url = urlInput.value.trim() || store.url;
  if (url) {
    await openUrl(url);
  }
};

// 同步外部变更
watch(
  () => store.url,
  (newUrl) => {
    urlInput.value = newUrl;
  }
);
</script>

<template>
  <div class="interactive-toolbar">
    <div class="toolbar-center">
      <el-input
        v-model="urlInput"
        placeholder="输入网址开始交互式提取..."
        @keyup.enter="handleGo"
      >
        <template #prefix>
          <el-tooltip
            content="在系统浏览器中打开"
            placement="top"
            :show-after="500"
          >
            <el-button
              link
              @click="openInBrowser"
              :disabled="!urlInput && !store.url"
            >
              <el-icon><ExternalLink /></el-icon>
            </el-button>
          </el-tooltip>
        </template>
        <template #suffix>
          <el-button link @click="handleRefresh">
            <el-icon><RotateCw /></el-icon>
          </el-button>
        </template>
      </el-input>
    </div>

    <div class="toolbar-right">
      <el-button-group>
        <el-tooltip
          content="保存当前页面的 Cookie 到身份卡片"
          placement="bottom"
          :show-after="500"
        >
          <el-button
            @click="emit('save-cookies')"
            :disabled="!store.isWebviewCreated || savingIdentity"
          >
            <el-icon><HardDriveDownload /></el-icon>
            <span>保存 Cookie</span>
          </el-button>
        </el-tooltip>
        <el-button @click="emit('open-cookie')">
          <el-icon><Cookie /></el-icon>
          <span>Cookie</span>
        </el-button>
        <el-button @click="emit('open-api')">
          <el-icon><Network /></el-icon>
          <span>API</span>
        </el-button>
      </el-button-group>

      <el-button type="primary" @click="emit('save')">
        <el-icon><Save /></el-icon>
        <span>保存配方</span>
      </el-button>
    </div>
  </div>
</template>

<style scoped>
.interactive-toolbar {
  height: 56px;
  padding: 0 16px;
  display: flex;
  align-items: center;
  gap: 16px;
  background-color: var(--sidebar-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  flex-shrink: 0;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.toolbar-center {
  flex: 1;
  max-width: 800px;
}

.toolbar-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

:deep(.el-input__wrapper) {
  background-color: var(--input-bg);
}
</style>
