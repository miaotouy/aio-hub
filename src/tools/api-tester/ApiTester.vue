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
  <div class="api-tester">
    <div class="tester-header">
      <div>
        <h2>API 测试工具</h2>
        <p>调试 HTTP 接口、LLM API 与流式响应</p>
      </div>
      <div class="header-actions">
        <el-select
          v-model="selectedPresetId"
          placeholder="快速预设"
          class="preset-selector-compact"
        >
          <el-option
            v-for="preset in store.availablePresets"
            :key="preset.id"
            :label="preset.name"
            :value="preset.id"
          />
        </el-select>
        <el-button @click="showProfileManager = true" type="primary" plain>
          配置
        </el-button>
      </div>
    </div>

    <!-- URL 构建器（独立横向占满） -->
    <UrlBuilder @send="handleSend" :is-loading="store.isLoading" />

    <div class="workbench">
      <!-- 左侧：请求配置区 -->
      <div class="left-panel">
        <!-- URL 变量编辑器 -->
        <UrlVariableEditor />

        <!-- 请求面板 -->
        <RequestPanel />

        <RequestHistory />
      </div>

      <!-- 右侧：响应查看区 -->
      <div class="right-panel">
        <ResponsePanel v-if="store.lastResponse" />
        <div v-else class="empty-response">
          <p>配置请求参数后，点击"发送"按钮查看响应结果</p>
        </div>
      </div>
    </div>

    <!-- 配置管理对话框 -->
    <ProfileManager
      v-if="showProfileManager"
      @close="showProfileManager = false"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, computed } from "vue";
import { ElSelect, ElOption, ElButton } from "element-plus";
import { useApiTesterStore } from "./stores/store";
import { customMessage } from "@utils/customMessage";
import UrlBuilder from "./components/UrlBuilder.vue";
import UrlVariableEditor from "./components/UrlVariableEditor.vue";
import RequestPanel from "./components/RequestPanel.vue";
import ResponsePanel from "./components/ResponsePanel.vue";
import ProfileManager from "./components/ProfileManager.vue";
import RequestHistory from "./components/RequestHistory.vue";

const store = useApiTesterStore();
const selectedPresetId = computed({
  get: () => store.selectedPreset?.id || "",
  set: (value: string) => {
    if (value) {
      store.selectPreset(value);
    }
  },
});
const showProfileManager = ref(false);

onMounted(() => {
  store.loadProfiles();
});

async function handleSend() {
  if (!store.buildUrl) {
    customMessage.warning("请输入有效的 API 地址");
    return;
  }
  await store.sendRequest();
}
</script>

<style scoped>
.api-tester {
  display: flex;
  flex-direction: column;
  height: 100%;
  box-sizing: border-box;
  overflow: hidden;
}

.tester-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-bottom: var(--border-width) solid var(--border-color);
  flex-shrink: 0;
}

.tester-header h2 {
  margin: 0;
  font-size: 24px;
  color: var(--text-color);
}

.tester-header p {
  margin: 4px 0 0;
  color: var(--text-color-light);
  font-size: 13px;
}

.header-actions {
  display: flex;
  gap: 12px;
  align-items: center;
}

.preset-selector-compact {
  min-width: 200px;
}

/* 工作台布局 */
.workbench {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  flex: 1;
  min-height: 0; /* 防止 flex 子项撑开容器 */
  overflow: hidden;
}

.left-panel,
.right-panel {
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  min-width: 0;
  min-height: 0;
}

.left-panel {
  border-right: var(--border-width) solid var(--border-color);
}

.empty-response {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-height: 200px;
}

.empty-response p {
  color: var(--text-color-light);
  font-size: 16px;
  text-align: center;
  padding: 40px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  margin: 16px;
  border-radius: 8px;
}
</style>
