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
import { computed, ref, watch } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import AgentAssetsManager from "./AgentAssetsManager.vue";
import type { AgentAsset, AssetGroup } from "../../../../shared/agents/types";

interface Props {
  modelValue: boolean;
  assets: AgentAsset[];
  assetGroups?: AssetGroup[];
  agentId: string;
  agentName?: string; // 用于标题显示的智能体名称
}

const props = defineProps<Props>();
const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "update:assets", value: AgentAsset[]): void;
  (e: "update:assetGroups", value: AssetGroup[]): void;
  (e: "physical-change"): void;
}>();

const filesChanged = ref(false);
watch(
  () => props.agentId,
  () => {
    filesChanged.value = false;
  }
);
const onFilesChanged = () => {
  filesChanged.value = true;
  emit("physical-change");
};

const visible = computed({
  get: () => props.modelValue,
  set: (val) => emit("update:modelValue", val),
});

const localAssets = computed({
  get: () => props.assets,
  set: (val) => emit("update:assets", val),
});

const localAssetGroups = computed({
  get: () => props.assetGroups || [],
  set: (val) => emit("update:assetGroups", val),
});
</script>

<template>
  <BaseDialog
    v-model="visible"
    :title="`资产管理 - ${agentName || agentId}`"
    width="90%"
    height="85vh"
    :show-footer="false"
  >
    <div class="asset-workspace">
      <p v-if="filesChanged" class="asset-file-notice" role="status">
        资源文件已更新，请在智能体编辑器中保存资产列表。
      </p>
      <AgentAssetsManager
        v-model="localAssets"
        v-model:asset-groups="localAssetGroups"
        :agent-id="agentId"
        :active="modelValue"
        @physical-change="onFilesChanged"
      />
    </div>
  </BaseDialog>
</template>

<style scoped>
.asset-workspace {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.asset-file-notice {
  margin: 0;
  padding: 8px 12px;
  color: var(--el-color-warning);
  background: var(--el-fill-color-light);
  font-size: 12px;
  flex-shrink: 0;
}
.asset-workspace > :deep(.agent-assets-manager) {
  flex: 1;
  height: auto;
  min-height: 0;
}
</style>
