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
  <div class="detail-panel">
    <div class="detail-header">
      <h3>请求详情</h3>
      <div class="header-actions">
        <button
          @click="copyAll"
          class="btn-copy"
          :disabled="!record"
          :title="maskApiKeys ? '复制全部（API Key将被打码）' : '复制全部'"
        >
          <Copy :size="14" />
          <span>复制全部</span>
          <Lock v-if="maskApiKeys" :size="11" class="mask-indicator" />
        </button>
        <button
          @click="$emit('close')"
          class="btn-close"
          :disabled="!record"
          title="关闭"
        >
          <X :size="18" />
        </button>
      </div>
    </div>

    <div v-if="!record" class="empty-state">
      <div class="empty-guidance">
        <div class="empty-icon">
          <ClipboardList :size="40" :stroke-width="1.2" />
        </div>
        <div class="empty-text">选择一条记录查看详情</div>
        <div class="empty-hint">点击左侧列表中的任意请求记录</div>
      </div>
    </div>

    <!--
        顶层 Tabs：总览 / 请求 / 响应
        性能关键：el-tab-pane 默认通过 display:none 隐藏，组件不会销毁，
        会导致隐藏的 Response Tab 在后台高频响应流式更新（编辑器重绘 / 解析等）。
        因此为每个面板内容加 v-if，物理销毁未激活的子树，彻底释放后台资源。
      -->
    <el-tabs v-else v-model="activeTab" class="detail-tabs">
      <el-tab-pane name="overview">
        <template #label>
          <span class="tab-label">
            <LayoutDashboard :size="14" />
            <span>总览</span>
          </span>
        </template>
        <div v-if="activeTab === 'overview'" class="tab-pane-content">
          <RecordOverviewTab
            :record="record"
            :mask-api-keys="maskApiKeys"
            :auto-estimate-tokens="autoEstimateTokens"
          />
        </div>
      </el-tab-pane>

      <el-tab-pane name="request">
        <template #label>
          <span class="tab-label">
            <ArrowUpFromLine :size="14" />
            <span>请求</span>
          </span>
        </template>
        <div v-if="activeTab === 'request'" class="tab-pane-content">
          <RequestPanel :record="record" :mask-api-keys="maskApiKeys" />
        </div>
      </el-tab-pane>

      <el-tab-pane name="response">
        <template #label>
          <span class="tab-label">
            <ArrowDownToLine :size="14" />
            <span>响应</span>
            <span
              v-if="isStreamingActive"
              class="response-live-dot"
              title="流式接收中"
            >
              <Circle :size="6" fill="currentColor" />
            </span>
          </span>
        </template>
        <div v-if="activeTab === 'response'" class="tab-pane-content">
          <ResponsePanel :record="record" :mask-api-keys="maskApiKeys" />
        </div>
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Circle,
  ClipboardList,
  Copy,
  LayoutDashboard,
  Lock,
  X,
} from "lucide-vue-next";
import { useRecordDetail } from "../composables/useRecordDetail";
import RecordOverviewTab from "./detail/RecordOverviewTab.vue";
import RequestPanel from "./detail/RequestPanel.vue";
import ResponsePanel from "./detail/ResponsePanel.vue";
import type { CombinedRecord } from "../types";

type TabName = "overview" | "request" | "response";

const props = defineProps<{
  record: CombinedRecord | null;
  maskApiKeys?: boolean;
  /** 是否在响应到达后自动执行客户端 Token 估算（全局设置） */
  autoEstimateTokens?: boolean;
}>();

defineEmits<{
  close: [];
}>();

// 当前激活的 Tab
const activeTab = ref<TabName>("overview");

// 头部「复制全部」按钮所需逻辑 + 流式标识
const { copyAll, isStreamingActive } = useRecordDetail(props);
</script>

<style scoped>
.detail-panel {
  background: var(--container-bg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.detail-header {
  min-height: 40px;
  box-sizing: border-box;
  padding: 5px 16px;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-bottom: var(--border-width) solid var(--border-color);
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-shrink: 0;
}

.detail-header h3 {
  margin: 0;
  color: var(--text-color);
  font-size: 15px;
}

.header-actions {
  display: flex;
  gap: 8px;
  align-items: center;
}

.btn-copy {
  padding: 6px 12px;
  background: var(--card-bg);
  color: var(--text-color);
  border: var(--border-width) solid var(--border-color);
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition:
    background 0.2s,
    border-color 0.2s;
}

.btn-copy:hover:not(:disabled) {
  background: var(--container-bg);
  border-color: var(--primary-color);
}

.mask-indicator {
  color: var(--el-color-warning, #e6a23c);
}

.btn-close {
  width: 30px;
  height: 30px;
  padding: 0;
  background: transparent;
  color: var(--text-color);
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  transition: background 0.2s;
}

.btn-close:hover:not(:disabled) {
  background: var(--card-bg);
}

.btn-copy:disabled,
.btn-close:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* Tabs 容器：占满剩余空间并允许内部滚动 */
.detail-tabs {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.detail-tabs :deep(.el-tabs__header) {
  margin: 0;
  padding: 0 16px;
  flex-shrink: 0;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}

.detail-tabs :deep(.el-tabs__nav-wrap::after) {
  background-color: var(--border-color);
  height: 1px;
}

.detail-tabs :deep(.el-tabs__content) {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.detail-tabs :deep(.el-tab-pane) {
  height: 100%;
}

.tab-pane-content {
  height: 100%;
  overflow-y: auto;
  padding: 16px;
  box-sizing: border-box;
}

/* Tab 标签样式 */
.tab-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.response-live-dot {
  display: inline-flex;
  align-items: center;
  color: var(--el-color-danger, #f56c6c);
  animation: blink 1s infinite;
}

@keyframes blink {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.3;
  }
}

/* 空状态样式 */
.empty-state {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--text-color-light);
  padding: 40px;
  text-align: center;
  box-sizing: border-box;
}

.empty-guidance {
  padding: 24px 28px;
  border-radius: 8px;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}

.empty-icon {
  margin-bottom: 16px;
  opacity: 0.5;
  color: var(--text-color-light);
}

.empty-text {
  font-size: 16px;
  color: var(--text-color);
  margin-bottom: 8px;
}

.empty-hint {
  font-size: 14px;
  color: var(--text-color-light);
}
</style>
