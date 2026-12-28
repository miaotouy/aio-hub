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
import {
  buildLibraryAssetRef,
  effectiveAssetGroup,
} from "@/shared/agents/asset-refs";
import { useAgentAssetContext } from "../../composables/useAgentAssetContext";
import { ref, watch, onBeforeUnmount } from "vue";
import { MagicStick } from "@element-plus/icons-vue";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import BaseDialog from "@/components/common/BaseDialog.vue";
import type { AgentAsset, AssetGroup } from "../../../../shared/agents/types";
import type { AssetDescriptionOperation } from "../../services/agentAssetDescriptionService";

interface Props {
  modelValue: boolean;
  asset: AgentAsset | null;
  sortedGroups: AssetGroup[];
  generateDescription: (
    asset: AgentAsset,
    signal: AbortSignal
  ) => AssetDescriptionOperation<string>;
  generationDisabled?: boolean;
  staged?: boolean;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "save", form: { id: string; description: string; group: string }): void;
  (e: "description-settings"): void;
}>();

const form = ref({ id: "", description: "", group: "default" });

const errorHandler = createModuleErrorHandler("AgentAssetDescriptionEdit");
const generating = ref(false);
let controller: AbortController | undefined;
let operation: AssetDescriptionOperation<string> | undefined;
const detachGeneration = () => {
  operation = undefined;
  controller?.abort();
  controller = undefined;
  generating.value = false;
};
watch(
  () => [props.modelValue, props.asset] as const,
  ([visible, asset]) => {
    detachGeneration();
    if (visible && asset) {
      form.value = {
        id: asset.id,
        description: asset.description || "",
        group: effectiveAssetGroup(asset, { assetGroups: props.sortedGroups }),
      };
    }
  },
  { immediate: true }
);
onBeforeUnmount(detachGeneration);
const cancelGeneration = async () => {
  const current = controller,
    task = operation;
  try {
    await task?.cancel();
    if (controller === current) detachGeneration();
  } catch (error) {
    if (controller === current) errorHandler.error(error, "取消资产描述失败");
  }
};

const generate = async () => {
  if (
    !props.asset ||
    generating.value ||
    props.generationDisabled ||
    props.staged
  )
    return;
  const asset = { ...props.asset, group: form.value.group };
  const originalDescription = form.value.description;
  const current = new AbortController();
  controller = current;
  generating.value = true;
  try {
    operation = props.generateDescription(asset, current.signal);
    const description = await operation.result;
    if (current.signal.aborted || controller !== current || !props.modelValue)
      return;
    if (form.value.description !== originalDescription) {
      customMessage.info("描述已被编辑，已保留当前输入；可再次生成");
      return;
    }
    form.value.description = description;
  } catch (error) {
    if (!current.signal.aborted && controller === current)
      errorHandler.error(error, "生成资产描述失败");
  } finally {
    if (controller === current) {
      controller = undefined;
      operation = undefined;
      generating.value = false;
    }
  }
};
const { viewer } = useAgentAssetContext();
const previewRef = (namespace = "self") =>
  buildLibraryAssetRef(
    { id: form.value.id || "ID", group: form.value.group },
    { assetGroups: props.sortedGroups },
    namespace
  );

const handleSave = () => {
  emit("save", { ...form.value });
};
</script>

<template>
  <BaseDialog
    :model-value="modelValue"
    @update:model-value="emit('update:modelValue', $event)"
    title="编辑资产信息"
    width="460px"
  >
    <el-form :model="form" label-width="60px" @submit.prevent="handleSave">
      <el-form-item label="ID" required>
        <el-input v-model="form.id" placeholder="唯一标识符，用于引用" />
        <div class="form-tip">
          当前角色：<code>{{ previewRef() }}</code>
          <div v-if="viewer?.shortId">
            指定角色：<code>{{ previewRef(viewer.shortId) }}</code>
          </div>
        </div>
      </el-form-item>
      <el-form-item label="描述">
        <el-input
          v-model="form.description"
          type="textarea"
          :rows="2"
          placeholder="资产描述（可选）"
        />
        <div v-if="!staged" class="description-actions">
          <el-button
            size="small"
            :icon="MagicStick"
            :loading="generating"
            :disabled="generationDisabled"
            @click="generate"
          >
            {{ form.description.trim() ? "重新生成" : "生成描述" }}
          </el-button>
          <el-button v-if="generating" size="small" @click="cancelGeneration"
            >取消生成</el-button
          >
          <el-button
            v-else
            link
            type="primary"
            @click="emit('description-settings')"
            >生成设置</el-button
          >
        </div>
      </el-form-item>
      <el-form-item label="分组">
        <el-select
          v-model="form.group"
          placeholder="选择或输入分组 ID"
          filterable
          allow-create
          default-first-option
          style="width: 100%"
        >
          <el-option label="未分组 (default)" value="default" />
          <el-option
            v-for="group in sortedGroups"
            :key="group.id"
            :label="`${group.displayName} (${group.id})`"
            :value="group.id"
          />
        </el-select> </el-form-item
    ></el-form>
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" @click="handleSave">保存</el-button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.description-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  width: 100%;
}
.form-tip {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
  line-height: 1.4;
}

code {
  background-color: var(--el-fill-color);
  padding: 2px 4px;
  border-radius: 4px;
  font-family: monospace;
}
</style>
