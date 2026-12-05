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
import { computed } from "vue";
import { useSettingsNavigator } from "@/composables/useSettingsNavigator";
import { useSelectableLlmModels } from "@/composables/useSelectableLlmModels";
import { useModelMetadata } from "@/composables/useModelMetadata";
import type { ModelCapabilities } from "@/types/llm-profiles";
import DynamicIcon from "@/components/common/DynamicIcon.vue";

interface Props {
  modelValue: string; // combo `profileId:modelId`
  capabilities?: Partial<ModelCapabilities>;
  excludeValues?: string[];
  disabled?: boolean;
  teleported?: boolean;
  popperClass?: string;
  placeholder?: string;
  clearable?: boolean;
  testId?: string;
}

interface Emits {
  (e: "update:modelValue", value: string): void;
}

const props = withDefaults(defineProps<Props>(), {
  disabled: false,
  capabilities: () => ({}),
  excludeValues: () => [],
  teleported: true,
  placeholder: "选择模型",
  clearable: true,
});
const emit = defineEmits<Emits>();

const { navigateToChannels } = useSettingsNavigator();
const { getModelIcon } = useModelMetadata();

const goToLlmSettings = () => {
  void navigateToChannels("llm-service");
};
const {
  matchingModels,
  selectableModels,
  selectedModelInfo,
  selectedModelIsSelectable,
  modelGroups,
} = useSelectableLlmModels({
  modelValue: () => props.modelValue,
  capabilities: () => props.capabilities,
  excludeValues: () => props.excludeValues,
});

// 当前选中的模型组合值
const selectedModelCombo = computed({
  get: () => props.modelValue,
  set: (value: string) => {
    emit("update:modelValue", value || "");
  },
});
</script>

<template>
  <div
    class="llm-model-selector"
    :data-testid="testId"
    :data-model-combo="modelValue || undefined"
  >
    <el-select
      v-model="selectedModelCombo"
      :placeholder="
        matchingModels.length > 0 && selectableModels.length === 0
          ? '暂无可选模型'
          : placeholder
      "
      :clearable="clearable"
      style="width: 100%"
      :disabled="
        disabled || (selectableModels.length === 0 && !selectedModelInfo)
      "
      :teleported="teleported"
      :popper-class="popperClass"
      class="custom-select"
      :data-model-combo="modelValue || undefined"
    >
      <template #prefix>
        <div v-if="selectedModelInfo" class="selected-model-display-prefix">
          <DynamicIcon
            :src="getModelIcon(selectedModelInfo.model) || ''"
            :alt="selectedModelInfo.label"
            class="model-icon"
          />
        </div>
      </template>

      <el-option-group v-for="group in modelGroups" :key="group" :label="group">
        <el-option
          v-for="item in selectableModels.filter((m) => m.group === group)"
          :key="item.value"
          :label="item.label"
          :value="item.value"
          data-testid="llm-model-option"
          :data-model-combo="item.value"
        >
          <div class="option-item">
            <DynamicIcon
              :src="getModelIcon(item.model) || ''"
              :alt="item.label"
              class="model-icon"
              lazy
            />
            <span class="model-name">{{ item.label }}</span>
            <el-text
              v-if="item.model.group"
              size="small"
              type="info"
              class="model-group-tag"
            >
              {{ item.model.group }}
            </el-text>
          </div>
        </el-option>
      </el-option-group>
      <el-option
        v-if="selectedModelInfo && !selectedModelIsSelectable"
        :label="selectedModelInfo.label"
        :value="selectedModelInfo.value"
      >
        <div class="option-item selected-fallback">
          <DynamicIcon
            :src="getModelIcon(selectedModelInfo.model) || ''"
            :alt="selectedModelInfo.label"
            class="model-icon"
            lazy
          />
          <span class="model-name">{{ selectedModelInfo.label }}</span>
          <el-text size="small" type="warning" class="model-group-tag">
            当前已选
          </el-text>
        </div>
      </el-option>
    </el-select>
    <el-link
      v-if="matchingModels.length === 0"
      type="warning"
      underline="never"
      style="margin-top: 8px; display: block; cursor: pointer"
      @click="goToLlmSettings"
    >
      请先在模型渠道中添加符合要求的模型
    </el-link>
  </div>
</template>

<style scoped>
.llm-model-selector {
  width: 100%;
}

.custom-select:deep(.el-input__wrapper) {
  padding-left: 8px;
}

.custom-select:deep(.el-input__prefix) {
  margin-right: 8px;
}

.selected-model-display-prefix {
  display: flex;
  align-items: center;
  gap: 8px;
}

.model-icon {
  width: 20px;
  height: 20px;
  border-radius: 4px;
}

.option-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}

.model-name {
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.model-group-tag {
  margin-left: auto;
  flex-shrink: 0;
}
</style>
