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
import { computed } from "vue";
import {
  InfoFilled,
  Warning,
  CircleCheck,
  Timer,
} from "@element-plus/icons-vue";
import { useStartupStore } from "@/stores/startupStore";
import StartupSettingsNotice from "@/components/common/StartupSettingsNotice.vue";
const startup = useStartupStore();
const toolsWithStartup = computed(() =>
  (startup.snapshot?.tasks ?? []).map((task) => ({
    ...task,
    config: { label: task.label, description: task.description },
  }))
);
const executionResults = computed(
  () =>
    new Map(
      (startup.snapshot?.tasks ?? []).flatMap((task) =>
        task.execution
          ? ([
              [
                task.id,
                {
                  ...task.execution,
                  success: task.execution.status === "completed",
                  error:
                    task.execution.status === "running"
                      ? "正在启动"
                      : task.execution.status === "cancelled"
                        ? "已取消"
                        : task.execution.error,
                },
              ],
            ] as const)
          : []
      )
    )
);
const toggleTask = (toolId: string, enabled: boolean) => {
  void startup.setEnabled(toolId, enabled);
};
const formatDuration = (ms: number) =>
  ms < 1000 ? ms + "ms" : (ms / 1000).toFixed(2) + "s";
</script>

<template>
  <div class="startup-settings" v-loading="startup.loading">
    <StartupSettingsNotice />
    <div class="startup-toolbar">
      <span>修改将在下次应用启动时执行。</span
      ><el-button
        size="small"
        :disabled="startup.saving || startup.loading"
        @click="startup.reload"
        >重新加载</el-button
      >
    </div>
    <div v-if="startup.ready && toolsWithStartup.length === 0" class="no-tasks">
      <el-empty description="暂无支持自启动的模块" :image-size="60" />
    </div>

    <div
      v-for="item in toolsWithStartup"
      :key="item.id"
      class="startup-item"
      :class="{ 'is-disabled': item.state.autoDisabled }"
    >
      <div class="item-main">
        <div class="item-info">
          <div class="item-header">
            <span class="item-label">{{ item.config.label }}</span>
            <el-tag
              v-if="item.state.autoDisabled"
              type="danger"
              size="small"
              effect="plain"
              class="status-tag"
            >
              <el-icon><Warning /></el-icon> 已自动禁用
            </el-tag>
          </div>
          <div class="item-desc">{{ item.config.description }}</div>
        </div>
        <div class="item-action">
          <el-switch
            :model-value="item.state.enabled"
            :disabled="!startup.ready || startup.loading || startup.saving"
            @update:model-value="
              (val: any) => toggleTask(item.id, val as boolean)
            "
          />
        </div>
      </div>

      <!-- 执行状态展示 -->
      <div v-if="executionResults.has(item.id)" class="item-status">
        <div
          class="status-detail"
          :class="
            ['running', 'cancelled'].includes(
              executionResults.get(item.id)!.status
            )
              ? 'pending'
              : executionResults.get(item.id)!.success
                ? 'success'
                : 'error'
          "
        >
          <el-icon v-if="executionResults.get(item.id)!.success"
            ><CircleCheck
          /></el-icon>
          <el-icon
            v-else-if="executionResults.get(item.id)!.status === 'running'"
            ><Timer
          /></el-icon>
          <el-icon
            v-else-if="executionResults.get(item.id)!.status === 'cancelled'"
            ><InfoFilled
          /></el-icon>
          <el-icon v-else><Warning /></el-icon>
          <span>{{
            executionResults.get(item.id)!.success
              ? "启动成功"
              : executionResults.get(item.id)!.error || "启动失败"
          }}</span>
          <span
            class="duration"
            v-if="executionResults.get(item.id)!.duration > 0"
          >
            <el-icon><Timer /></el-icon>
            {{ formatDuration(executionResults.get(item.id)!.duration) }}
          </span>
        </div>
      </div>

      <!-- 熔断信息提示 -->
      <div v-if="item.state.autoDisabled" class="breaker-info">
        <el-alert
          :title="`连续 ${item.state.consecutiveFailures} 次启动失败，已自动关闭。`"
          type="error"
          :description="
            item.state.lastError ? `错误信息: ${item.state.lastError}` : ''
          "
          show-icon
          :closable="false"
        />
      </div>
    </div>

    <div class="startup-tips">
      <el-icon><InfoFilled /></el-icon>
      <span
        >启动任务由后台执行。连续失败后会自动关闭，修正配置后可重新开启。</span
      >
    </div>
  </div>
</template>

<style scoped>
.startup-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: var(--text-color-secondary);
  font-size: 12px;
}
.startup-settings {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.startup-item {
  background: var(--card-bg);
  border: var(--border-width) solid var(--border-color);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 8px;
  padding: 16px;
  transition: all 0.3s ease;
}

.startup-item:hover {
  border-color: var(--primary-color);
  background: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.05)
  );
}

.startup-item.is-disabled {
  border-color: var(--el-color-danger-light-5);
  background: rgba(
    var(--el-color-danger-rgb),
    calc(var(--card-opacity) * 0.02)
  );
}

.item-main {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}

.item-info {
  flex: 1;
}

.item-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.item-label {
  font-weight: 600;
  font-size: 14px;
  color: var(--text-color);
}

.item-desc {
  font-size: 12px;
  color: var(--text-color-secondary);
  line-height: 1.4;
}

.status-tag {
  display: flex;
  align-items: center;
  gap: 4px;
}

.item-status {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed var(--border-color);
}

.status-detail {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.status-detail.success {
  color: var(--el-color-success);
}

.status-detail.pending {
  color: var(--text-color-secondary);
}

.status-detail.error {
  color: var(--el-color-danger);
}

.duration {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--text-color-secondary);
}

.breaker-info {
  margin-top: 12px;
}

.startup-tips {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 6px;
  font-size: 12px;
  color: var(--text-color-secondary);
  line-height: 1.4;
}

.no-tasks {
  padding: 20px 0;
}

:deep(.el-alert__title) {
  font-size: 12px;
}
:deep(.el-alert__description) {
  font-size: 11px;
  margin-top: 4px;
}
</style>
