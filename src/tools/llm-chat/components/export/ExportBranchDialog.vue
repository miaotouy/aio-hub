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
    title="导出对话"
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
            v-model:include-preset="includePreset"
            v-model:merge-preset-into-messages="mergePresetIntoMessages"
            v-model:include-user-profile="includeUserProfile"
            v-model:include-agent-info="includeAgentInfo"
            v-model:include-model-info="includeModelInfo"
            v-model:include-token-usage="includeTokenUsage"
            v-model:include-attachments="includeAttachments"
            v-model:include-errors="includeErrors"
            v-model:include-reasoning="includeReasoning"
            v-model:convert-html-to-markdown="convertHtmlToMarkdown"
            v-model:use-context-pipeline="useContextPipeline"
            :preset-count="presetCount"
          />
          <!-- 导出信息摘要 -->
          <div
            v-if="
              !pipelineActive &&
              (participatingAgents.length || participatingModels.length)
            "
            class="export-summary"
          >
            <div
              v-if="participatingAgents.length"
              class="summary-item summary-item-full"
            >
              <span class="summary-label">参与智能体:</span>
              <div class="summary-value agents-list">
                <div
                  v-for="agent in participatingAgents"
                  :key="agent.id || agent.name"
                  class="agent-item"
                >
                  <Avatar
                    v-if="agent.icon"
                    :src="agent.avatarSrc || ''"
                    :alt="agent.name!"
                    :size="20"
                    shape="square"
                    :radius="4"
                    :border="false"
                  />
                  <span class="agent-name">{{ agent.name || "未知" }}</span>
                </div>
              </div>
            </div>
            <div class="summary-item" v-if="participatingModels.length > 0">
              <span class="summary-label">涉及模型:</span>
              <span class="summary-value">{{
                participatingModels.join(", ")
              }}</span>
            </div>
          </div>
        </div>

        <ExportPreviewSection
          :content="previewContent"
          :loading="previewLoading"
          :error="previewError"
          @retry="previewRetry++"
          :format="exportFormat"
        />
      </div>
    </template>

    <template #footer>
      <el-button
        v-if="!pipelineActive"
        :disabled="!selection.selected.value.length"
        @click="handleShareScreenshot"
      >
        <el-icon style="margin-right: 4px"><Camera /></el-icon>
        生成分享长图
      </el-button>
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
          !session
        "
      >
        导出
      </el-button>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import type { ScreenshotSelection } from "@/tools/llm-chat/components/screenshot/useMessageSelection";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { ref, computed, watch } from "vue";
import { getAppTimezone } from "@/utils/time";
import { useChatStorageSeparated } from "../../composables/storage/useChatStorageSeparated";
import {
  previewBranchExport,
  saveBranchExport,
  releaseBranchExport,
} from "../../services/branchExportClient";
import type {
  BranchPreviewCommand,
  BranchPreviewResult,
} from "@/shared/runtime/branch-exports";
import { getBranchExportPath } from "@/shared/chat/export-content";
import {
  readingStepMode,
  type StepMode,
} from "../../../../shared/chat/export-roles";
import { ElButton, ElIcon } from "element-plus";
import { Camera } from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { useExportSelection } from "./useExportSelection";
import ExportOptionsPanel from "./ExportOptionsPanel.vue";
import ExportPreviewSection from "./ExportPreviewSection.vue";
import Avatar from "@/components/common/Avatar.vue";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../../shared/chat/session";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";
import { save } from "@/platform/native/dialog";
import { customMessage } from "@/utils/customMessage";
import { formatDateTime } from "@/utils/time";
import { sanitizeFilename } from "@/utils/fileUtils";
import { createModuleLogger } from "@/utils/logger";

interface Props {
  visible: boolean;
  presetCount?: number;
  session: ChatSessionDetail | null;
  sessionIndex?: ChatSessionIndex | null;
  messageId: string;
}

interface Emits {
  (e: "update:visible", value: boolean): void;
  (e: "exported"): void;
  (e: "screenshot", picks: ScreenshotSelection): void;
}

const props = withDefaults(defineProps<Props>(), {
  presetCount: 0,
});

const emit = defineEmits<Emits>();

/** 转发到父级: 关闭导出弹窗, 让父级打开截图分享弹窗 */
const handleShareScreenshot = () => {
  localVisible.value = false;
  emit("screenshot", {
    messages: selection.messages.value,
    roles: [...selection.roles.value],
    ids: selection.selected.value.map((m) => m.id),
  });
};

const { currentAgentId } = useLlmChatUiState();

const localVisible = computed({
  get: () => props.visible,
  set: (value) => emit("update:visible", value),
});

// 导出格式
const exportFormat = ref<"markdown" | "text" | "json" | "raw">("markdown");

// 细粒度的导出选项
const includePreset = ref(false);
const mergePresetIntoMessages = ref(true);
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
const useContextPipeline = ref(false);

const exporting = ref(false);

const logger = createModuleLogger("ExportBranchDialog");
const agentStore = useAgentStore();
const storage = useChatStorageSeparated();

// 计算路径中的所有参与节点
const pathNodes = computed(() => {
  if (!props.session || !props.session.nodes || !props.messageId) return [];
  if (!props.session.nodes[props.messageId]) return [];
  return getBranchExportPath(
    props.session,
    props.messageId,
    exportFormat.value === "raw"
  );
});

const selection = useExportSelection(
  () => pathNodes.value,
  exportFormat,
  bodyOnly,
  stepMode,
  includeReasoning
);
const pipelineActive = computed(
  () =>
    useContextPipeline.value &&
    exportFormat.value !== "raw" &&
    !(
      (exportFormat.value === "text" || exportFormat.value === "markdown") &&
      bodyOnly.value
    )
);

// 获取所有参与的智能体信息
const participatingAgents = computed(() => {
  const agentsMap = new Map<
    string,
    { id?: string; name: string; icon?: string; avatarSrc: string | null }
  >();

  selection.selected.value.forEach((node) => {
    if (node.role === "assistant" && node.metadata) {
      const agentName = node.metadata.agentName || "未知助手";
      const agentId = node.metadata.agentId;
      const key = agentId || agentName;

      if (!agentsMap.has(key)) {
        // 使用 resolveAgentAvatarPath 纯函数解析头像路径
        const entity = agentId
          ? { id: agentId, icon: node.metadata.agentIcon }
          : null;
        const avatarSrc = entity ? resolveAgentAvatarPath(entity) : null;

        agentsMap.set(key, {
          id: agentId,
          name: agentName,
          icon: node.metadata.agentIcon,
          avatarSrc,
        });
      }
    }
  });

  return Array.from(agentsMap.values());
});

// 获取所有涉及的模型信息
const participatingModels = computed(() => {
  const models = new Set<string>();
  selection.selected.value.forEach((node) => {
    if (node.role === "assistant" && node.metadata) {
      if (node.metadata.modelName) {
        models.add(node.metadata.modelName);
      } else if (node.metadata.modelId) {
        models.add(node.metadata.modelId);
      }
    }
  });
  return Array.from(models);
});

const previewContent = ref("");
const previewLoading = ref(false);
const previewError = ref("");
const previewRetry = ref(0);
const preparedExport = ref<BranchPreviewResult | null>(null);

// 异步更新预览内容
watch(
  [
    localVisible,
    previewRetry,
    () => props.session,
    () => props.messageId,
    () => props.sessionIndex,
    exportFormat,
    selection.roles,
    selection.nodeIds,
    includePreset,
    mergePresetIntoMessages,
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
    useContextPipeline,
    () =>
      agentStore.getAgentById(currentAgentId.value || "")?.repositoryRevision,
    currentAgentId,
  ],
  async (_value, _previous, onCleanup) => {
    const requestId = crypto.randomUUID();
    preparedExport.value = null;
    previewContent.value = "";
    previewError.value = "";
    previewLoading.value = true;
    let current = true;
    onCleanup(() => {
      current = false;
      void releaseBranchExport(requestId).catch(() => {});
    });
    if (!localVisible.value) {
      previewLoading.value = false;
      previewContent.value = "";
      return;
    }
    if (!props.session || !props.messageId || !props.sessionIndex) {
      previewLoading.value = false;
      previewContent.value = "暂无会话数据";
      return;
    }

    if (
      !selection.roles.value.length ||
      (!pipelineActive.value && !selection.selected.value.length)
    ) {
      previewLoading.value = false;
      return;
    }
    try {
      await storage.flushSession(props.sessionIndex.id);
      if (!current) return;
      const savedReference = (id: string | undefined) => {
        const agent = id ? agentStore.getAgentById(id) : undefined;
        return id
          ? { id, expectedRevision: agent?.repositoryRevision ?? 0 }
          : undefined;
      };
      const command: BranchPreviewCommand = {
        requestId,
        session: {
          id: props.sessionIndex.id,
          expectedRevision:
            props.session.repositoryRevision ??
            props.sessionIndex.repositoryRevision ??
            0,
        },
        nodeId: props.messageId,
        ...(includePreset.value &&
        !pipelineActive.value &&
        exportFormat.value !== "raw" &&
        currentAgentId.value
          ? { presetAgent: savedReference(currentAgentId.value) }
          : {}),
        ...(pipelineActive.value
          ? {
              contextAgent: savedReference(
                props.session.nodes[props.messageId]?.metadata?.agentId ||
                  currentAgentId.value ||
                  undefined
              ),
            }
          : {}),
        format: exportFormat.value,
        exportedAt: new Date().toISOString(),
        timezone: getAppTimezone(),
        options: {
          roles: [...selection.roles.value],
          ...(!pipelineActive.value && selection.nodeIds.value
            ? { nodeIds: selection.nodeIds.value }
            : {}),
          ...(exportFormat.value === "markdown" || exportFormat.value === "text"
            ? {
                bodyOnly: bodyOnly.value,
                includeSpeaker: includeSpeaker.value,
                stepMode: readingStepMode(
                  stepMode.value,
                  exportFormat.value === "text"
                ),
              }
            : {}),
          includePreset:
            includePreset.value &&
            !pipelineActive.value &&
            exportFormat.value !== "raw",
          mergePresetIntoMessages: mergePresetIntoMessages.value,
          includeUserProfile: includeUserProfile.value,
          includeAgentInfo: includeAgentInfo.value,
          includeModelInfo: includeModelInfo.value,
          includeTokenUsage: includeTokenUsage.value,
          includeAttachments: includeAttachments.value,
          includeErrors: includeErrors.value,
          includeReasoning: includeReasoning.value,
          convertHtmlToMarkdown: convertHtmlToMarkdown.value,
          useContextPipeline: pipelineActive.value,
        },
      };
      const result = await previewBranchExport(command);
      if (current) {
        previewContent.value = result.content;
        preparedExport.value = result;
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
  if (!props.session || !props.sessionIndex) {
    customMessage.error("没有活动会话");
    return;
  }

  exporting.value = true;
  try {
    const prepared = preparedExport.value;
    if (!prepared) throw new Error("请等待预览生成后重试");
    const fileExtension =
      exportFormat.value === "markdown"
        ? "md"
        : exportFormat.value === "text"
          ? "txt"
          : "json";
    const filterName =
      fileExtension === "txt"
        ? "纯文本"
        : fileExtension === "md"
          ? "Markdown"
          : "JSON";

    // 保存文件 (使用本地时间)
    const timestamp = formatDateTime(new Date(), "yyyy-MM-dd");

    // 清理文件名，确保 Windows 下可用
    const safeSessionName = sanitizeFilename(
      props.sessionIndex.name || "未命名会话"
    );
    const defaultName = `${safeSessionName}-分支-${timestamp}.${fileExtension}`;

    const filePath = await save({
      defaultPath: defaultName,
      filters: [
        {
          name: filterName,
          extensions: [fileExtension],
        },
      ],
    });

    if (filePath) {
      await saveBranchExport(
        {
          previewId: prepared.previewId,
          expectedDigest: prepared.digest,
          destination: filePath,
        },
        () => {
          localVisible.value = false;
        }
      );
      customMessage.success("分支导出成功");
      emit("exported");
      localVisible.value = false;
    }
  } catch (error) {
    logger.error("导出分支失败", error, { nodeId: props.messageId });
    customMessage.error(
      "导出失败：" + (error instanceof Error ? error.message : String(error))
    );
  } finally {
    exporting.value = false;
  }
};
</script>

<style scoped src="./export-dialog.css"></style>
<style scoped>
.agents-list {
  gap: 12px;
}

.agent-item {
  display: flex;
  align-items: center;
  gap: 6px;
}

.agent-name {
  font-weight: 500;
}
</style>
