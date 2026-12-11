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
import ApprovalSettingsDialog from "./components/ApprovalSettingsDialog.vue";
import { ref, onMounted, onUnmounted, nextTick } from "vue";
import { useStorage } from "@vueuse/core";
import { Search, FileText, Zap, ListTodo } from "lucide-vue-next";
import { toolCatalog } from "@/services/tool-catalog";
import { createModuleLogger } from "@/utils/logger";
import { createToolDiscoveryService } from "./core/discovery";

const logger = createModuleLogger("tool-calling/tester-ui");
import { VcpToolCallingProtocol } from "./core/protocols/vcp-protocol";

// 导入拆分后的组件
import DiscoveryPane from "./components/DiscoveryPane.vue";
import ExecutorPane from "./components/ExecutorPane.vue";
import ParserPane from "./components/ParserPane.vue";
import BackendTaskMonitor from "./components/BackendTaskMonitor.vue";

// --- 服务初始化 ---
const discoveryService = createToolDiscoveryService();
const vcpProtocol = new VcpToolCallingProtocol();

const approvalDialogVisible = ref(false);
const catalogError = toolCatalog.error;
const activeTab = useStorage("tool-calling-tester-active-tab", "discovery");
const discoveredGroups = ref<any[]>([]);
const executorRef = ref<InstanceType<typeof ExecutorPane> | null>(null);

const refreshDiscovery = async () => {
  try {
    await toolCatalog.refresh();
  } catch {
    return;
  }
  discoveredGroups.value = discoveryService.getDiscoveredMethods();
  logger.info(
    `工具库已刷新，当前发现 ${discoveredGroups.value.length} 个工具组`,
    {
      tools: discoveredGroups.value.map((g) => g.toolId),
    }
  );
};

/**
 * 处理从 Discovery 加载到 Executor
 */
const handleLoadToExecutor = (group: any, method: any) => {
  activeTab.value = "executor";
  // 等待 DOM 更新后调用子组件方法
  nextTick(() => {
    executorRef.value?.loadMethod(group, method);
  });
};

let unsubscribe: (() => void) | null = null;

onMounted(() => {
  refreshDiscovery();
  // 订阅注册表变更，自动刷新工具列表
  unsubscribe = toolCatalog.subscribe(() => {
    discoveredGroups.value = discoveryService.getDiscoveredMethods();
  });
});

onUnmounted(() => {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
});
</script>

<template>
  <div class="tool-calling-tester-container">
    <div class="tool-settings-toolbar">
      <el-button @click="approvalDialogVisible = true">审批模型设置</el-button>
    </div>
    <ApprovalSettingsDialog v-model="approvalDialogVisible" />
    <div v-if="catalogError" class="catalog-error" role="alert">
      <span>工具服务暂时无法连接，请重试。</span>
      <el-button size="small" @click="refreshDiscovery">重试</el-button>
    </div>
    <el-tabs v-model="activeTab" class="main-tabs">
      <!-- 1. 工具库浏览 -->
      <el-tab-pane name="discovery">
        <template #label>
          <div class="tab-label">
            <el-icon><Search /></el-icon>
            <span>工具库浏览</span>
          </div>
        </template>
        <DiscoveryPane
          :groups="discoveredGroups"
          @refresh="refreshDiscovery"
          @load="handleLoadToExecutor"
        />
      </el-tab-pane>

      <!-- 2. 执行沙盒 -->
      <el-tab-pane name="executor">
        <template #label>
          <div class="tab-label">
            <el-icon><Zap /></el-icon>
            <span>执行沙盒</span>
          </div>
        </template>
        <ExecutorPane ref="executorRef" :groups="discoveredGroups" />
      </el-tab-pane>

      <!-- 3. 解析验证 -->
      <el-tab-pane name="parser">
        <template #label>
          <div class="tab-label">
            <el-icon><FileText /></el-icon>
            <span>解析器验证</span>
          </div>
        </template>
        <ParserPane :protocol="vcpProtocol" :groups="discoveredGroups" />
      </el-tab-pane>

      <!-- 4. 异步任务 -->
      <el-tab-pane name="async-tasks">
        <template #label>
          <div class="tab-label">
            <el-icon><ListTodo /></el-icon>
            <span>后台任务</span>
          </div>
        </template>
        <BackendTaskMonitor />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.tool-settings-toolbar {
  display: flex;
  justify-content: flex-end;
  padding: 8px 16px;
  border-bottom: 1px solid var(--border-color);
  background: var(--card-bg);
}
.tool-calling-tester-container {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.catalog-error {
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  color: var(--el-color-danger);
  border-bottom: var(--border-width) solid var(--border-color);
}

.main-tabs {
  height: 100%;
  display: flex;
  flex-direction: column;
}

:deep(.el-tabs__header) {
  backdrop-filter: blur(var(--ui-blur));
  margin: 0;
  padding: 0 16px;
  background-color: var(--sidebar-bg);
  border-bottom: var(--border-width) solid var(--border-color);
}

:deep(.el-tabs__content) {
  flex: 1;
  overflow: hidden;
}

:deep(.el-tab-pane) {
  height: 100%;
}

.tab-label {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
}

:deep(.el-tabs__nav-wrap::after) {
  display: none;
}

:deep(.el-tabs__active-bar) {
  height: 3px;
  border-radius: 3px;
}
</style>
