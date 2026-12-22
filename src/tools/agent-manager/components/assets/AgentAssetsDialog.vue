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
import { computed, inject } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import AgentHistoryControls from "../management/AgentHistoryControls.vue";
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
const history = inject<{ keydown: (event: KeyboardEvent) => void } | undefined>(
  "agent-editor-history",
  undefined
);
const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "update:assets", value: AgentAsset[]): void;
  (e: "update:assetGroups", value: AssetGroup[]): void;
}>();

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
  >
    <div
      class="asset-workspace"
      tabindex="-1"
      autofocus
      @keydown="history?.keydown($event)"
    >
      <AgentAssetsManager
        v-model="localAssets"
        v-model:asset-groups="localAssetGroups"
        :agent-id="agentId"
        :active="modelValue"
      />
    </div>
    <template #footer>
      <div class="asset-footer" @keydown="history?.keydown($event)">
        <AgentHistoryControls />
        <el-button @click="visible = false">关闭</el-button>
      </div>
    </template>
  </BaseDialog>
</template>

<style scoped>
.asset-workspace {
  outline: none;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.asset-workspace > :deep(.agent-assets-manager) {
  flex: 1;
  height: auto;
  min-height: 0;
}
.asset-footer {
  display: flex;
  align-items: center;
  gap: 12px;
}
</style>
