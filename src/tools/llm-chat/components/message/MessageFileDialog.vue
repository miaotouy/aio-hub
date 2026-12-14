<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<template>
  <BaseDialog
    :model-value="true"
    :title="file.name"
    :width="viewable ? '80%' : '460px'"
    :height="viewable ? '80vh' : 'auto'"
    @close="emit('close')"
  >
    <div v-if="failure && sourceMode" class="file-summary">{{ failure }}</div>
    <img
      v-else-if="svg && !sourceMode"
      class="vector-preview"
      :src="toLocalAssetUrl(file.path)"
      :alt="file.name"
      @error="sourceMode = true"
    />
    <RichCodeEditor
      v-else-if="viewable"
      :model-value="text"
      :language="svg ? 'xml' : extension"
      read-only
    />
    <div v-else class="file-summary">
      <File :size="24" />{{ assetManagerEngine.formatFileSize(file.size) }}
    </div>
    <template #footer>
      <div class="file-actions">
        <el-button v-if="svg" @click="sourceMode = !sourceMode">{{
          sourceMode ? "查看图像" : "查看源码"
        }}</el-button>
        <el-button
          v-if="viewable && sourceMode && !failure"
          :disabled="!text"
          @click="copySource"
          >复制</el-button
        >
        <el-button @click="reveal">在文件夹中显示</el-button>
        <el-button type="primary" @click="saveMessageFile(file)"
          >另存为</el-button
        >
      </div>
    </template>
  </BaseDialog>
</template>
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { File } from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import RichCodeEditor from "@/components/common/RichCodeEditor.vue";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { readTextFile } from "@/platform/native/fs";
import { writeText } from "@/platform/native/clipboard";
import { revealInFileManager } from "@/platform/modules/opener";
import { toLocalAssetUrl } from "@/platform/modules/assets";
import { getLanguageDefinition } from "@/utils/codeLanguages";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  saveMessageFile,
  type MessageFile,
} from "../../composables/features/useMessageResources";
const props = defineProps<{ file: MessageFile }>();
const emit = defineEmits<{ close: [] }>();
const errors = createModuleErrorHandler("MessageFileDialog");
const extension = computed(
  () => props.file.path.split(".").pop()?.toLowerCase() || ""
);
const svg = computed(() => extension.value === "svg");
const viewable = computed(
  () =>
    svg.value ||
    !!getLanguageDefinition(extension.value) ||
    /^(txt|csv|log|ini|toml|env|md|py|xml|html|json|yaml|yml)$/.test(
      extension.value
    )
);
const sourceMode = ref(!svg.value);
const text = ref("");
const failure = ref("");
watch(
  sourceMode,
  async (show) => {
    if (!show || !viewable.value || text.value) return;
    failure.value = "";
    try {
      const file = await props.file.resolve();
      text.value = await readTextFile(file.path);
    } catch {
      failure.value = "无法读取源码，请检查文件或另存后查看";
    }
  },
  { immediate: true }
);
async function reveal() {
  try {
    await revealInFileManager((await props.file.resolve()).path);
  } catch (error) {
    errors.error(error, "定位失败，请检查文件是否仍在原处");
  }
}
async function copySource() {
  try {
    await writeText(text.value);
    customMessage.success("已复制");
  } catch (error) {
    errors.error(error, "复制失败，请重试");
  }
}
</script>
<style scoped>
.vector-preview {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.file-actions,
.file-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.file-actions {
  justify-content: flex-end;
}
.file-actions :deep(.el-button) {
  margin: 0;
}
.file-summary {
  color: var(--text-color-secondary);
  padding-block: 8px;
}
</style>
