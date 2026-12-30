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
    title="导出会话"
    width="1100px"
    height="85vh"
    :close-on-backdrop-click="true"
  >
    <template #content>
      <div class="export-container">
        <div class="export-settings">
          <ExportOptionsPanel
            v-model:format="exportFormat"
            :selection="selection"
            v-model:body-only="bodyOnly"
            v-model:include-speaker="includeSpeaker"
            v-model:step-mode="stepMode"
            v-model:include-user-profile="includeUserProfile"
            v-model:include-agent-info="includeAgentInfo"
            v-model:include-model-info="includeModelInfo"
            v-model:include-token-usage="includeTokenUsage"
            v-model:include-attachments="includeAttachments"
            v-model:include-errors="includeErrors"
            v-model:include-reasoning="includeReasoning"
            v-model:convert-html-to-markdown="convertHtmlToMarkdown"
            is-session
          />
          <!-- 导出信息摘要 -->
          <div class="export-summary">
            <div class="summary-item summary-item-full">
              <span class="summary-label">导出来源:</span
              ><span class="summary-value">已保存的会话内容</span>
            </div>
            <div class="summary-item summary-item-full">
              <span class="summary-label">会话名称:</span>
              <span class="summary-value">{{
                sessionIndex?.name || "未命名"
              }}</span>
            </div>
            <div class="summary-item">
              <span class="summary-label">创建时间:</span>
              <span class="summary-value">{{
                formatDate(sessionIndex?.createdAt)
              }}</span>
            </div>
            <div class="summary-item">
              <span class="summary-label">更新时间:</span>
              <span class="summary-value">{{
                formatDate(sessionIndex?.updatedAt)
              }}</span>
            </div>
            <div class="summary-item">
              <span class="summary-label">总消息数:</span>
              <span class="summary-value">{{ totalMessageCount }} 条</span>
            </div>
            <div class="summary-item" v-if="branchCount > 1">
              <span class="summary-label">分支数:</span>
              <span class="summary-value">{{ branchCount }} 个</span>
            </div>
          </div>
        </div>

        <ExportPreviewSection
          :session-detail="sessionDetail ?? null"
          :messages="selection.selected.value"
          :content="previewContent"
          :loading="previewLoading"
          :error="previewError"
          @retry="previewRetry++"
          :format="exportFormat"
        />
      </div>
    </template>

    <template #footer>
      <el-button @click="localVisible = false">取消</el-button>
      <el-button
        type="primary"
        @click="handleExport"
        :loading="exporting"
        :disabled="
          previewLoading ||
          !!previewError ||
          !preparedExport ||
          !previewContent ||
          !sessionDetail
        "
      >
        导出
      </el-button>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import {
  previewSessionExport,
  releaseSessionExport,
  saveSessionExport,
} from "../../services/sessionExportClient";
import type {
  SessionPreviewCommand,
  SessionPreviewResult,
} from "@/shared/runtime/session-exports";
import { ref, computed, watch } from "vue";
import {
  readingStepMode,
  type StepMode,
} from "../../../../shared/chat/export-roles";
import { ElButton } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { useExportSelection } from "./useExportSelection";
import ExportOptionsPanel from "./ExportOptionsPanel.vue";
import ExportPreviewSection from "./ExportPreviewSection.vue";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../../shared/chat/session";
import { sanitizeFilename } from "@/utils/fileUtils";
import { save } from "@/platform/native/dialog";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { getSessionExportTree } from "@/shared/chat/export-content";
import { getEffectiveMessageCount } from "../../../../shared/chat/session-message-count";
import { formatDateTime, getAppTimezone } from "@/utils/time";

interface Props {
  visible: boolean;
  sessionIndex: ChatSessionIndex | null;
  sessionDetail?: ChatSessionDetail | null;
}

interface Emits {
  (e: "update:visible", value: boolean): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();

const localVisible = computed({
  get: () => props.visible,
  set: (value) => emit("update:visible", value),
});

// 导出格式
const exportFormat = ref<"markdown" | "text" | "json" | "backup" | "raw">(
  "markdown"
);

// 细粒度的导出选项
const includeUserProfile = ref(true);
const includeAgentInfo = ref(true);
const includeModelInfo = ref(true);
const includeTokenUsage = ref(true);
const includeAttachments = ref(true);
const includeErrors = ref(true);
const includeReasoning = ref(true);
const bodyOnly = ref(false);
const includeSpeaker = ref(false);
const stepMode = ref<StepMode>("fold");
const convertHtmlToMarkdown = ref(true);

const exporting = ref(false);
const errorHandler = createModuleErrorHandler("LlmChat/ExportSessionDialog");

const selection = useExportSelection(
  () => {
    if (!props.sessionDetail) return [];
    const { orderedNodes, allHiddenNodeIds } = getSessionExportTree(
      props.sessionDetail,
      exportFormat.value === "raw" || exportFormat.value === "json"
    );
    return Array.from(orderedNodes()).filter(
      (m) => !allHiddenNodeIds.has(m.id)
    );
  },
  exportFormat,
  bodyOnly,
  stepMode,
  includeReasoning
);
watch([localVisible, () => props.sessionIndex?.id], () => selection.reset());

// 格式化日期
const formatDate = (timestamp?: string) => {
  if (!timestamp) return "未知";
  return new Date(timestamp).toLocaleString("zh-CN");
};

// 计算有效消息数（排除根节点和未固化开场白）
const totalMessageCount = computed(() => {
  if (props.sessionDetail?.nodes) {
    return getEffectiveMessageCount(
      props.sessionDetail.nodes,
      props.sessionDetail.rootNodeId
    );
  }
  return props.sessionIndex?.messageCount || 0;
});

// 计算分支数（拥有多个子节点的节点数量）
const branchCount = computed(() => {
  if (!props.sessionDetail || !props.sessionDetail.nodes) return 0;
  let count = 0;
  Object.values(props.sessionDetail.nodes).forEach((node: any) => {
    if (node.childrenIds && node.childrenIds.length > 1) {
      count += node.childrenIds.length;
    }
  });
  return count;
});

// 生成预览内容
const previewContent = ref("");
const previewLoading = ref(false);
const previewError = ref("");
const previewRetry = ref(0);

const preparedExport = ref<{
  command: SessionPreviewCommand;
  result: SessionPreviewResult;
} | null>(null);

// 异步更新预览内容
watch(
  [
    localVisible,
    previewRetry,
    () => props.sessionIndex,
    () => props.sessionDetail,
    exportFormat,
    selection.roles,
    selection.nodeIds,
    includeUserProfile,
    includeAgentInfo,
    includeModelInfo,
    includeTokenUsage,
    includeAttachments,
    includeErrors,
    includeReasoning,
    bodyOnly,
    includeSpeaker,
    stepMode,
    convertHtmlToMarkdown,
  ],
  async (_value, _previous, onCleanup) => {
    preparedExport.value = null;
    previewContent.value = "";
    previewError.value = "";
    previewLoading.value = true;
    let current = true;
    let previewId: string | undefined;
    onCleanup(() => {
      current = false;
      if (previewId) void releaseSessionExport(previewId).catch(() => {});
    });
    if (!localVisible.value) {
      previewLoading.value = false;
      previewContent.value = "";
      return;
    }
    if (!props.sessionIndex) {
      previewLoading.value = false;
      previewContent.value = "暂无会话数据";
      return;
    }

    if (!props.sessionDetail) {
      previewLoading.value = false;
      previewContent.value = "正在加载会话详情...";
      return;
    }

    if (exportFormat.value !== "backup" && !selection.selected.value.length) {
      previewLoading.value = false;
      return;
    }
    try {
      const command: SessionPreviewCommand = {
        session: {
          id: props.sessionIndex.id,
          expectedRevision: props.sessionIndex.repositoryRevision ?? 0,
        },
        activeLeafId: props.sessionDetail.activeLeafId,
        format: exportFormat.value,
        options:
          exportFormat.value === "backup"
            ? {}
            : {
                roles: [...selection.roles.value],
                ...(selection.nodeIds.value
                  ? { nodeIds: selection.nodeIds.value }
                  : {}),
                ...(exportFormat.value === "markdown" ||
                exportFormat.value === "text"
                  ? {
                      bodyOnly: bodyOnly.value,
                      includeSpeaker: includeSpeaker.value,
                      stepMode: readingStepMode(
                        stepMode.value,
                        exportFormat.value === "text"
                      ),
                    }
                  : {}),
                includeUserProfile: includeUserProfile.value,
                includeAgentInfo: includeAgentInfo.value,
                includeModelInfo: includeModelInfo.value,
                includeTokenUsage: includeTokenUsage.value,
                includeAttachments: includeAttachments.value,
                includeErrors: includeErrors.value,
                includeReasoning: includeReasoning.value,
                convertHtmlToMarkdown: convertHtmlToMarkdown.value,
              },
        exportedAt: new Date().toISOString(),
        timezone: getAppTimezone(),
      };
      const result = await previewSessionExport(command);
      previewId = result.previewId;
      if (!current) {
        void releaseSessionExport(previewId).catch(() => {});
        return;
      }
      if (current) {
        previewContent.value = result.content;
        preparedExport.value = { command, result };
      }
    } catch (err) {
      if (!current) return;
      previewContent.value = "";
      previewError.value =
        err instanceof Error
          ? `${err.message}。请重新加载会话或刷新预览后重试`
          : "预览生成失败，请重试";
    } finally {
      if (current) previewLoading.value = false;
    }
  },
  { immediate: true, deep: true }
);
const handleExport = async () => {
  if (previewLoading.value || previewError.value || !previewContent.value)
    return;
  if (!props.sessionIndex || !props.sessionDetail) {
    customMessage.error("没有可导出的会话数据");
    return;
  }

  try {
    exporting.value = true;

    const prepared = preparedExport.value;
    if (!prepared) throw Error("请刷新预览后导出");

    // 生成默认文件名 (使用本地时间)
    const timestamp = formatDateTime(new Date(), "yyyy-MM-dd");

    const extension =
      prepared.command.format === "markdown"
        ? "md"
        : prepared.command.format === "text"
          ? "txt"
          : "json";

    // 对会话名称和时间戳分别清理并合并，确保万无一失
    const safeSessionName = sanitizeFilename(
      props.sessionIndex.name || "未命名会话"
    );
    const defaultFileName = `${safeSessionName}-${timestamp}.${extension}`;

    // 打开保存对话框
    const filePath = await save({
      defaultPath: defaultFileName,
      filters: [
        {
          name:
            extension === "txt"
              ? "纯文本"
              : extension === "md"
                ? "Markdown 文件"
                : "JSON 文件",
          extensions: [extension],
        },
      ],
    });

    if (!filePath) {
      exporting.value = false;
      return;
    }

    await saveSessionExport(
      {
        previewId: prepared.result.previewId,
        expectedDigest: prepared.result.digest,
        destination: filePath,
      },
      () => customMessage.info("已开始导出，可在工具任务查看进度与结果")
    );

    customMessage.success("会话导出成功");
    localVisible.value = false;
  } catch (error) {
    errorHandler.error(error, "导出失败");
  } finally {
    exporting.value = false;
  }
};
</script>

<style scoped src="./export-dialog.css"></style>
