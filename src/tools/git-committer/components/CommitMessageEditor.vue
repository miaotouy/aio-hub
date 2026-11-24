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
  <section class="commit-message-editor" aria-label="提交信息编辑器">
    <header class="editor-toolbar">
      <span class="editor-title">{{ repoName }}</span>
      <el-button
        size="small"
        :type="wordWrap ? 'primary' : 'default'"
        :aria-pressed="wordWrap"
        plain
        @click="wordWrap = !wordWrap"
      >
        <WrapText :size="14" />
        <span>自动换行</span>
      </el-button>
    </header>
    <textarea
      ref="textarea"
      v-model="draft"
      class="draft-textarea"
      :wrap="wordWrap ? 'soft' : 'off'"
      :readonly="isGenerating"
      aria-label="提交信息"
      placeholder="输入提交标题和正文"
      spellcheck="false"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, toRef } from "vue";
import { WrapText } from "lucide-vue-next";
import { repositories } from "../composables/useGitCommitterState";
import { useGitRepoWorkflow } from "../composables/useGitRepoWorkflow";

const props = defineProps<{ repoPath: string }>();
const { draft, isGenerating } = useGitRepoWorkflow(toRef(props, "repoPath"));
const wordWrap = ref(true);
const textarea = ref<HTMLTextAreaElement | null>(null);
const repoName = computed(() => {
  const repo = repositories.value.find((item) => item.path === props.repoPath);
  return repo?.alias || repo?.name || "提交信息";
});

onMounted(() => textarea.value?.focus({ preventScroll: true }));
</script>

<style scoped>
.commit-message-editor {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 12px;
  gap: 10px;
}

.editor-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.editor-toolbar :deep(.el-button > span) {
  gap: 5px;
}

.editor-title {
  color: var(--el-text-color-regular);
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.draft-textarea {
  flex: 1;
  box-sizing: border-box;
  width: 100%;
  min-height: 0;
  padding: 12px;
  resize: none;
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  background: var(--input-bg);
  color: var(--el-text-color-primary);
  font: 13px/1.65 monospace;
}

.draft-textarea:focus-visible {
  outline: 1px solid var(--el-color-primary);
  outline-offset: -1px;
}
</style>
