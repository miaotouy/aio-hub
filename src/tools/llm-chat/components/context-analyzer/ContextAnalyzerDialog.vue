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
  <BaseDialog
    v-model="localVisible"
    title="上下文分析器"
    width="90%"
    height="85vh"
    :close-on-backdrop-click="true"
    content-class="context-analyzer-dialog-content"
  >
    <template #content>
      <div class="analyzer-content">
        <details
          v-if="
            contextData?.attachmentWarnings?.length && activeTab !== 'changes'
          "
          class="attachment-warnings"
        >
          <summary>
            {{
              contextData.attachmentWarnings.length
            }}
            个附件超出大小限制，预览仅保留附件信息，Token 用量为估算值。查看详情
          </summary>
          <div v-for="(warning, i) in contextData.attachmentWarnings" :key="i">
            {{ warning }}
          </div>
        </details>
        <el-tabs
          v-model="activeTab"
          class="analyzer-tabs"
          :class="{ 'show-status': showStatus }"
        >
          <el-tab-pane label="结构化视图" name="structured">
            <StructuredView
              v-if="contextData"
              :context-data="contextData"
              @show-request="activeTab = 'raw'"
              @show-analysis="activeTab = 'analysis'"
            />
          </el-tab-pane>

          <el-tab-pane lazy label="请求预览" name="raw">
            <RawRequestView v-if="contextData" :context-data="contextData" />
          </el-tab-pane>

          <el-tab-pane lazy label="内容分析" name="analysis">
            <AnalysisChartView
              v-if="contextData"
              :context-data="contextData"
              :is-active="activeTab === 'analysis'"
            />
          </el-tab-pane>

          <el-tab-pane lazy label="上下文轨迹" name="changes">
            <ChangesAndCacheView
              :session-detail="sessionDetail"
              :node-id="nodeId"
              :is-active="visible && activeTab === 'changes'"
            />
          </el-tab-pane>

          <el-tab-pane lazy label="宏调试" name="macro">
            <MacroDebugView v-if="contextData" :context-data="contextData" />
          </el-tab-pane>

          <el-tab-pane lazy label="变量状态" name="variables">
            <VariablesView v-if="contextData" :context-data="contextData" />
          </el-tab-pane>
        </el-tabs>
        <div v-if="showStatus" class="analysis-status" role="status">
          <el-icon v-if="loading" class="loading-icon" :size="32"
            ><Loading
          /></el-icon>
          <el-icon v-else class="error-icon" :size="32"
            ><WarningFilled
          /></el-icon>
          <p>{{ loading ? step : error }}</p>
        </div>
      </div>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { ref, watch, computed } from "vue";
import { Loading, WarningFilled } from "@element-plus/icons-vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import ChangesAndCacheView from "./ChangesAndCacheView.vue";
import StructuredView from "./StructuredView.vue";
import RawRequestView from "./RawRequestView.vue";
import AnalysisChartView from "./AnalysisChartView.vue";
import MacroDebugView from "./MacroDebugView.vue";
import VariablesView from "./VariablesView.vue";
import { createChatContextPreview } from "../../services/contextPreview";
import type { ContextPreviewData } from "../../../../shared/chat/context";
import { useLlmChatStore } from "../../stores/llmChatStore";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../shared/chat/session";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const getLlmContextForPreview = createChatContextPreview();
const logger = createModuleLogger("llm-chat/context-analyzer-dialog");
const errorHandler = createModuleErrorHandler(
  "llm-chat/context-analyzer-dialog"
);

const props = defineProps<{
  visible: boolean;
  nodeId: string | null;
  sessionIndex: ChatSessionIndex | null;
  sessionDetail: ChatSessionDetail | null;
}>();

const emit = defineEmits<{
  (e: "update:visible", value: boolean): void;
}>();

const localVisible = computed({
  get: () => props.visible,
  set: (value) => emit("update:visible", value),
});

const activeTab = ref<
  "structured" | "raw" | "analysis" | "macro" | "variables" | "changes"
>("structured");
const loading = ref(false);
const error = ref<string | null>(null);
const contextData = ref<ContextPreviewData | null>(null);

const step = ref("");
const showStatus = computed(
  () => activeTab.value !== "changes" && (loading.value || !!error.value)
);

watch(
  [
    () => props.visible,
    () => props.sessionDetail?.id,
    () => props.nodeId,
    () => useLlmChatStore().contextAnalyzerPendingInput,
  ],
  ([visible], _, onCleanup) => {
    contextData.value = null;
    error.value = null;
    loading.value = false;
    if (!visible) {
      activeTab.value = "structured";
      return;
    }
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    void analyzeContext(controller.signal);
  },
  { immediate: true }
);

async function analyzeContext(signal: AbortSignal) {
  if (!props.nodeId || !props.sessionIndex || !props.sessionDetail) {
    error.value = "缺少必要参数";
    return;
  }

  loading.value = true;

  try {
    const chatStore = useLlmChatStore();

    const node = props.sessionDetail.nodes?.[props.nodeId];
    const historicalAgentId = node?.metadata?.agentId;

    // 从 store 获取待发送输入
    const pendingInput = chatStore.contextAnalyzerPendingInput;

    const result = await getLlmContextForPreview(
      props.sessionDetail,
      props.nodeId,
      historicalAgentId,
      {
        pendingInput,
        signal,
        onProgress: (message) => {
          step.value = message;
        },
      }
    );

    if (signal.aborted) return;
    if (!result) {
      error.value = "无法生成上下文预览数据";
      logger.warn("上下文分析失败", { nodeId: props.nodeId });
      return;
    }

    contextData.value = result;
  } catch (err) {
    if (signal.aborted) return;
    error.value = err instanceof Error ? err.message : "分析上下文时发生错误";
    errorHandler.handle(err as Error, {
      userMessage: "上下文分析异常",
      context: { nodeId: props.nodeId },
      showToUser: false,
    });
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}
</script>

<style scoped>
.attachment-warnings {
  flex: none;
  max-height: 20vh;
  overflow: auto;
  overflow-wrap: anywhere;
  color: var(--el-color-warning);
  line-height: 1.6;
  margin-bottom: 8px;
}

.attachment-warnings summary {
  cursor: pointer;
}

.analyzer-tabs.show-status {
  flex: none;
}

.show-status :deep(.el-tabs__content) {
  display: none;
}

.analysis-status {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex: 1;
  gap: 16px;
}

.loading-icon {
  animation: rotate 1s linear infinite;
  color: var(--el-color-primary);
}

@keyframes rotate {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.error-icon {
  color: var(--el-color-danger);
}
.analyzer-content {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.analyzer-tabs {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

:deep(.el-tabs__content) {
  flex: 1;
  overflow: hidden;
  display: flex;
}

:deep(.el-tab-pane) {
  height: 100%;
  overflow-y: auto;
  flex: 1;
}

/* 移除 BaseDialog 默认的 content padding 和滚动 */
:deep(.context-analyzer-dialog-content) {
  padding: 0 !important;
  overflow: hidden !important;
}
</style>
