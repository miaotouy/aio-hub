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
import { inject, ref, watch, type ShallowRef } from "vue";
import { convertFileSrc } from "@/platform/native/core";
import { createModuleLogger } from "@/utils/logger";
import { getAgentPrivateAssetPath } from "../../services/agentPrivateAssetClient";
import type { AgentAssetDraft } from "../../services/agentAssetDraft";

const props = defineProps<{
  agentId: string;
  assetPath: string;
}>();
const assetDraft = inject<ShallowRef<AgentAssetDraft | undefined> | undefined>(
  "agent-asset-draft",
  undefined
);

const src = ref("");
const failed = ref(false);
const retry = ref(0);
const logger = createModuleLogger("AgentAssetThumbnail");

watch(
  () =>
    [props.agentId, props.assetPath, assetDraft?.value, retry.value] as const,
  async ([agentId, assetPath, draft], _previous, onCleanup) => {
    let active = true;
    onCleanup(() => {
      active = false;
    });
    src.value = "";
    failed.value = false;
    try {
      const preview = draft?.preview(assetPath);
      if (preview) {
        src.value = preview;
        return;
      }
      const path = await getAgentPrivateAssetPath(agentId, assetPath);
      if (active) src.value = convertFileSrc(path);
    } catch (error) {
      if (!active) return;
      failed.value = true;
      logger.warn("加载资产预览失败", { agentId, assetPath, error });
    }
  },
  { immediate: true }
);
</script>

<template>
  <img
    v-if="src && !failed"
    :src="src"
    class="w-full h-full object-cover"
    loading="lazy"
    @error="failed = true"
  />
  <div v-else-if="failed" class="preview-error">
    <slot name="fallback"><span>预览加载失败</span></slot>
    <button type="button" aria-label="重试加载预览" @click.stop="retry++">
      重试
    </button>
  </div>
  <slot v-else name="fallback" />
</template>

<style scoped>
.preview-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--el-text-color-secondary);
}
.preview-error button {
  padding: 4px 8px;
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
  background: var(--input-bg);
  color: var(--el-text-color-primary);
  cursor: pointer;
}
.preview-error button:hover {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
}
</style>
