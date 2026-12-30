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
  <div class="preview-section">
    <div class="preview-header">
      <div class="header-left">
        <h4>内容预览</h4>
        <span v-if="loading" class="preview-stats" role="status"
          >正在生成预览…</span
        >
        <span v-else-if="!error && !content" class="preview-stats" role="status"
          >请先选择要导出的消息</span
        >
        <span v-else-if="!error" class="preview-stats">{{ previewStats }}</span>
      </div>
      <div class="header-actions">
        <el-button-group>
          <el-tooltip
            v-if="format === 'markdown'"
            :content="
              viewMode === 'preview' ? '查看 Markdown 源码' : '查看渲染预览'
            "
            placement="top"
            :show-after="500"
          >
            <el-button
              :disabled="loading || !!error || !content"
              size="small"
              :icon="viewMode === 'preview' ? Code : Book"
              :aria-label="
                viewMode === 'preview' ? '查看 Markdown 源码' : '查看渲染预览'
              "
              @click="toggleViewMode"
            />
          </el-tooltip>
          <el-tooltip content="复制内容" placement="top" :show-after="500">
            <el-button
              :disabled="loading || !!error || !content"
              size="small"
              :icon="Copy"
              aria-label="复制内容"
              @click="handleCopy"
            />
          </el-tooltip>
        </el-button-group>
      </div>
    </div>
    <div v-if="error" class="preview-error" role="alert">
      <span>{{ error }}</span>
      <el-button size="small" @click="emit('retry')">重试</el-button>
    </div>
    <div
      v-if="content || loading"
      v-show="content"
      class="preview-content"
      :aria-busy="loading"
    >
      <RichTextRenderer
        v-if="format === 'markdown' && viewMode === 'preview'"
        :key="sessionDetail?.id"
        :resources="resources"
        :content="previewMarkdown"
        v-bind="rendererSettingsProps"
        class="markdown-preview"
      />
      <RichCodeEditor
        v-else
        :model-value="content"
        :language="previewLanguage"
        :read-only="true"
        class="code-preview"
      />
    </div>
    <MessageFileDialog
      v-if="filePreview"
      :key="filePreview.path"
      :file="filePreview"
      @close="filePreview = undefined"
    />
    <CollectAssetDialog
      v-if="collectingId"
      :model-value="true"
      :asset-id="collectingId"
      @update:model-value="collectingId = ''"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, shallowRef, watch, defineAsyncComponent } from "vue";
import { ElButton, ElButtonGroup, ElTooltip } from "element-plus";
import { Copy, Book, Code } from "lucide-vue-next";
import { useClipboard } from "@vueuse/core";
import { customMessage } from "@/utils/customMessage";
import RichCodeEditor from "@/components/common/RichCodeEditor.vue";
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLibraryCatalogCache } from "@/tools/agent-manager/composables/useAgentAssetContext";
import { isImageLibrary } from "@/shared/agents/library";
import type { ChatAgent } from "@/shared/agents/types";
import {
  buildAgentAssetUrlSync,
  processMessageAssetsSync,
} from "../../utils/agentAssetUtils";
import {
  exportedAssetOwnerIds,
  resolveExportedAssets,
} from "@/shared/agents/asset-bindings";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { buildRichTextRendererSettings } from "../../utils/richTextRendererSettings";

import type { ChatSessionDetail } from "@/shared/chat/session";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { useMessageResources } from "../../composables/features/useMessageResources";
import MessageFileDialog from "../message/MessageFileDialog.vue";

const CollectAssetDialog = defineAsyncComponent(
  () => import("@/tools/agent-manager/components/CollectAssetDialog.vue")
);
interface Props {
  sessionDetail: ChatSessionDetail | null;
  messages: ChatMessageNode[];
  content: string;
  loading?: boolean;
  error?: string;
  format: "markdown" | "text" | "json" | "backup" | "raw";
}

const props = defineProps<Props>();
const {
  resources,
  preview: filePreview,
  collectingId,
} = useMessageResources({
  get message() {
    return props.messages;
  },
  get sessionDetail() {
    return props.sessionDetail;
  },
});
const agents = useAgentStore();
const catalogs = useLibraryCatalogCache();
const imageLibraries = shallowRef(new Map<string, ChatAgent>());
const exportedImageLibraries = computed(() =>
  props.format === "markdown"
    ? [...exportedAssetOwnerIds(props.content)].filter(isImageLibrary)
    : []
);
watch(
  [exportedImageLibraries, catalogs.revision],
  async ([ids], _, onCleanup) => {
    let active = true;
    onCleanup(() => {
      active = false;
    });
    const libraries = await Promise.all(ids.map((id) => catalogs.catalog(id)));
    if (active) {
      imageLibraries.value = new Map(
        libraries.flatMap((library) =>
          library ? [[library.id, library] as const] : []
        )
      );
    }
  },
  { immediate: true }
);
// Only the renderer receives local URLs. Source view, clipboard and saved bytes stay identical.
const previewMarkdown = computed(() =>
  processMessageAssetsSync(
    resolveExportedAssets(props.content, (id, entryId) => {
      const agent = isImageLibrary(id)
        ? imageLibraries.value.get(id)
        : agents.getAgentById(id);
      const asset = agent?.assets?.find((item) => item.entryId === entryId);
      return agent && asset ? buildAgentAssetUrlSync(asset, agent) : null;
    })
  )
);
const emit = defineEmits<{ (event: "retry"): void }>();
const { settings } = useChatSettings();
const rendererSettingsProps = computed(() =>
  buildRichTextRendererSettings(settings.value.uiPreferences)
);

const viewMode = ref<"preview" | "source">("preview");
const { copy } = useClipboard();

const previewLanguage = computed(() => {
  if (
    props.format === "json" ||
    props.format === "backup" ||
    props.format === "raw"
  ) {
    return "json";
  }
  return props.format === "text" ? "text" : "markdown";
});

const previewStats = computed(() => {
  const lines = props.content.split("\n").length;
  const chars = props.content.length;
  const formatLabel =
    props.format === "raw"
      ? "Raw JSON"
      : props.format === "backup"
        ? "备份 JSON"
        : props.format === "text"
          ? "TXT"
          : props.format === "json"
            ? "JSON"
            : "Markdown";
  return `${lines} 行 · ${chars} 字符 · ${formatLabel}`;
});

const handleCopy = () => {
  copy(props.content);
  customMessage.success("已复制到剪贴板");
};

const toggleViewMode = () => {
  viewMode.value = viewMode.value === "preview" ? "source" : "preview";
};
</script>

<style scoped>
.preview-error {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px;
  color: var(--el-color-danger);
}
.preview-section {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
  background-color: var(--card-bg);
}

.preview-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 12px;
  background-color: var(--container-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  flex-shrink: 0;
}

.header-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.preview-header h4 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-color);
}

.preview-stats {
  font-size: 12px;
  color: var(--text-color-light);
}

.preview-content {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.markdown-preview {
  padding: 16px;
  overflow-y: auto;
  height: 100%;
}

.code-preview {
  height: 100%;
  border: none;
}
</style>
