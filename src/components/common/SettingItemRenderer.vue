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
  <el-form-item
    :label="paired ? rowLabel : resolvedLabel"
    :data-setting-id="item.id"
    :class="[
      'setting-item-renderer-form-item',
      {
        'setting-item-highlight': isHighlighted,
        'paired-row': paired,
        'paired-wide':
          paired &&
          (item.collapsible ||
            item.component === 'PromptEditor' ||
            resolvedProps.type === 'textarea' ||
            typeof item.component !== 'string'),
        'paired-switch': paired && item.component === 'ElSwitch',
        'setting-item-external': item.plainText,
      },
    ]"
  >
    <template v-if="paired" #label>
      <span class="paired-title">{{ rowLabel }}</span>
      <span v-if="item.hint && item.plainText" class="paired-hint">{{
        resolvedHint
      }}</span>
      <span v-else-if="item.hint" class="paired-hint" v-html="resolvedHint" />
      <span v-if="selectedOptionDescription" class="paired-hint">{{
        selectedOptionDescription
      }}</span>
    </template>
    <!-- Block layout (default) -->
    <template v-if="paired || item.layout !== 'inline'">
      <div class="setting-item-content">
        <!-- Collapsible Component Template -->
        <div v-if="item.collapsible" class="full-width" style="width: 100%">
          <el-collapse v-model="activeCollapseNames">
            <el-collapse-item
              :title="item.collapsible.title"
              :name="item.collapsible.name"
            >
              <div :style="item.collapsible.style">
                <component
                  v-if="isComponentLoaded"
                  :is="resolvedComponent"
                  :model-value="modelValue"
                  @update:model-value="handleUpdate"
                  @change="handleChange"
                  v-bind="resolvedProps"
                  :loading="isLoading"
                />
              </div>
            </el-collapse-item>
          </el-collapse>
        </div>

        <!-- FileSelector Component -->
        <el-input
          v-else-if="item.component === 'FileSelector'"
          :model-value="modelValue"
          @update:model-value="handleUpdate"
          v-bind="resolvedProps"
          class="full-width"
        >
          <template #append>
            <el-button
              @click="handleAction"
              title="选择文件"
              style="padding: 8px"
            >
              <el-icon><FolderOpened /></el-icon>
            </el-button>
          </template>
        </el-input>

        <!-- Standard Component -->
        <component
          v-else-if="item.component !== 'SliderWithInput'"
          :is="resolvedComponent"
          :class="componentClasses"
          :model-value="modelValue"
          @update:model-value="handleUpdate"
          v-bind="resolvedProps"
        >
          <!-- RadioGroup options -->
          <template v-if="item.component === 'ElRadioGroup' && resolvedOptions">
            <template v-if="resolvedProps.type === 'button'">
              <el-radio-button
                v-for="option in resolvedOptions"
                :key="option.value.toString()"
                :value="option.value"
              >
                {{ option.label }}
              </el-radio-button>
            </template>
            <el-radio
              v-else
              v-for="option in resolvedOptions"
              :key="option.value.toString()"
              :value="option.value"
            >
              {{ option.label }}
            </el-radio>
          </template>
          <!-- Select options -->
          <template v-if="item.component === 'ElSelect' && resolvedOptions">
            <el-option
              v-for="option in resolvedOptions"
              :key="option.value.toString()"
              :label="option.label"
              :value="option.value"
              :title="option.description"
            >
              <div class="select-option-with-tags">
                <span>{{ option.label }}</span>
                <div
                  v-if="option.tags && option.tags.length > 0"
                  class="tags-container"
                >
                  <el-tag
                    v-for="tag in option.tags"
                    :key="tag"
                    size="small"
                    :type="
                      tag === '基础'
                        ? 'success'
                        : tag === '高级'
                          ? 'warning'
                          : 'info'
                    "
                    class="option-tag"
                  >
                    {{ tag }}
                  </el-tag>
                </div>
              </div>
            </el-option>
          </template>
        </component>

        <output
          v-if="paired && item.component === 'ElSlider'"
          class="paired-value"
          >{{ sliderText ?? modelValue }}</output
        >
        <!-- SliderWithInput Custom Composite Component -->
        <div
          v-if="item.component === 'SliderWithInput'"
          class="slider-with-input"
        >
          <el-slider
            :model-value="modelValue"
            @update:model-value="handleUpdate"
            v-bind="resolvedProps"
            class="slider-part"
          />
          <el-input-number
            :model-value="modelValue"
            @update:model-value="handleUpdate"
            v-bind="resolvedProps"
            class="input-part"
            :controls="true"
          />
        </div>

        <div
          v-if="item.slots?.append"
          class="append-slot"
          @click="handleAction"
        >
          <component :is="item.slots.append" />
        </div>
      </div>

      <template v-if="!paired">
        <div v-if="item.hint && item.plainText" class="form-hint">
          {{ resolvedHint }}
        </div>
        <div
          v-else-if="item.hint"
          class="form-hint"
          v-html="resolvedHint"
        ></div>

        <!-- 选项详情显示 - 仅显示当前选中的 -->
        <div v-if="selectedOptionDescription" class="form-hint">
          {{ selectedOptionDescription }}
        </div>
      </template>
    </template>
    <!-- Inline layout -->
    <template v-else>
      <div class="setting-item-content-inline">
        <component
          :is="resolvedComponent"
          :class="componentClasses"
          :model-value="modelValue"
          @update:model-value="handleUpdate"
          v-bind="resolvedProps"
        />
        <div v-if="item.hint && item.plainText" class="form-hint-inline">
          {{ resolvedHint }}
        </div>
        <div
          v-else-if="item.hint"
          class="form-hint-inline"
          v-html="resolvedHint"
        ></div>
      </div>
    </template>
  </el-form-item>
</template>

<script setup lang="ts">
import { computed, ref, watch, nextTick } from "vue";
import {
  ElCollapse,
  ElCollapseItem,
  ElSlider,
  ElInputNumber,
  ElRadio,
  ElRadioButton,
  ElOption,
  ElTag,
  ElFormItem,
  ElSwitch,
  ElRadioGroup,
  ElInput,
  ElSelect,
  ElIcon,
  ElButton,
} from "element-plus";
import { FolderOpened } from "@element-plus/icons-vue";
import { get, set } from "lodash-es";
import PromptEditor from "@/components/common/PromptEditor.vue";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import type { SettingItem } from "@/types/settings-renderer";
import type { Component } from "vue";

const props = defineProps<{
  item: SettingItem<any>;
  paired?: boolean;
  /** 用于插值和可见性判断的上下文设置对象 */
  settings: any;
  /** 实际进行双向绑定的设置对象 (如果不提供则使用 settings) */
  actualSettings?: any;
  isHighlighted?: boolean;
  customComponents?: Record<string, Component>;
}>();

const emit = defineEmits<{
  (e: "update:settings", value: any): void;
  (e: "action", actionName: string): void;
}>();

// --- 解析逻辑 ---

const modelValue = computed({
  get: () => {
    if (!props.item.modelPath) return undefined;
    // 优先从实际绑定的设置中取值，如果没有则从上下文 settings 中取值
    const target = props.actualSettings || props.settings;
    const val = get(target, props.item.modelPath);
    // 如果值为 undefined，尝试使用配置中的默认值
    if (val === undefined && props.item.defaultValue !== undefined) {
      return props.item.defaultValue;
    }
    return val;
  },
  set: (val) => {
    if (!props.item.modelPath) return;
    // 始终更新实际绑定的设置对象
    const target = props.actualSettings || props.settings;
    const newSettings = { ...target };
    set(newSettings, props.item.modelPath, val);
    emit("update:settings", newSettings);
  },
});

const handleUpdate = (val: any) => {
  modelValue.value = val;
};

const handleChange = () => {
  // 即使没有具体的 modelPath 修改，也触发一次更新，强制父组件感知
  // 这对于像 PipelineConfig 这样自己管理状态的组件很有用
  const target = props.actualSettings || props.settings;
  emit("update:settings", { ...target });
};

// 基础组件映射表
const baseComponentMap: Record<string, any> = {
  ElSwitch,
  ElSlider,
  ElRadioGroup,
  ElInputNumber,
  ElInput,
  ElSelect,
  PromptEditor,
  LlmModelSelector,
};

const resolvedComponent = computed(() => {
  const comp = props.item.component;
  if (typeof comp === "string") {
    return baseComponentMap[comp] || comp;
  }
  return comp;
});

const resolvedProps = computed(() => {
  if (typeof props.item.props === "function") {
    return props.item.props(props.settings);
  }
  return props.item.props || {};
});

const resolvedOptions = computed(() => {
  if (typeof props.item.options === "function") {
    return props.item.options(props.settings);
  }
  return props.item.options;
});

const selectedOptionDescription = computed(() => {
  if (props.item.component === "ElSelect" && resolvedOptions.value) {
    const option = resolvedOptions.value.find(
      (opt: any) => opt.value === modelValue.value
    );
    return option?.description;
  }
  return undefined;
});

// 模板字符串替换 helper
const renderTemplate = (tpl: string) => {
  return tpl.replace(/\{\{ (.*?) \}\}/g, (_, expression) => {
    try {
      // eslint-disable-next-line no-new-func
      return new Function("localSettings", `return ${expression}`)(
        props.settings
      );
    } catch (e) {
      return `{{ ${expression} }}`;
    }
  });
};

const resolvedLabel = computed(() =>
  props.item.plainText ? props.item.label : renderTemplate(props.item.label)
);
// Built-in slider labels may include a formatted value (units, seconds, percentages).
const sliderSuffix = computed(() =>
  !props.item.plainText &&
  ["ElSlider", "SliderWithInput"].includes(String(props.item.component)) &&
  props.item.label.includes("{{")
    ? resolvedLabel.value.match(/\s*[(（]([^()（）]+)[)）]$/)
    : null
);
const sliderText = computed(() => sliderSuffix.value?.[1]);
const rowLabel = computed(() =>
  sliderSuffix.value
    ? resolvedLabel.value.slice(0, sliderSuffix.value.index)
    : resolvedLabel.value
);
const resolvedHint = computed(() =>
  props.item.plainText ? props.item.hint : renderTemplate(props.item.hint)
);

const componentClasses = computed(() => {
  const classes: string[] = [];
  const p = resolvedProps.value;
  if (
    props.item.component === "ElSlider" ||
    (props.item.component === "ElInput" && p?.type === "textarea") ||
    props.item.component === "SliderWithInput" ||
    props.item.component === "FileSelector" ||
    (props.item.component === "ElRadioGroup" && p?.type === "button")
  ) {
    classes.push("full-width");
  }
  return classes;
});

const handleAction = () => {
  if (props.item.action) {
    emit("action", props.item.action);
  }
};

// --- Collapsible 懒加载逻辑 ---
const activeCollapseNames = ref<string[]>([]);
const isComponentLoaded = ref(false);
const isLoading = ref(false);

watch(
  activeCollapseNames,
  (newNames) => {
    if (
      props.item.collapsible &&
      newNames.includes(props.item.collapsible.name) &&
      !isComponentLoaded.value
    ) {
      if (props.item.collapsible.useLoading) {
        isLoading.value = true;
        setTimeout(() => {
          isLoading.value = false;
        }, 500);
      }
      isComponentLoaded.value = true;
    }
  },
  { immediate: true }
);

if (!props.item.collapsible) {
  isComponentLoaded.value = true;
}
defineExpose({
  async revealSetting() {
    if (props.item.collapsible) {
      activeCollapseNames.value = [props.item.collapsible.name];
      isComponentLoaded.value = true;
      await nextTick();
    }
    return props.item.id;
  },
});
</script>

<style scoped>
.full-width {
  flex: 1;
}

/* 统一处理撑满宽度的组件样式 */
:deep(.el-radio-group.full-width) {
  display: flex !important;
  width: 100%;
  backdrop-filter: none !important; /* 修复滤镜导致的光晕/背景色异常 */
  background: transparent !important;
}

:deep(.el-radio-group.full-width .el-radio-button) {
  flex: 1;
}

:deep(.el-radio-group.full-width .el-radio-button__inner) {
  width: 100%;
}

.setting-item-content {
  display: flex;
  width: 100%;
  gap: 8px;
  align-items: center;
}

.setting-item-content-inline {
  display: flex;
  align-items: center;
}

.setting-item-content > :deep(.full-width) {
  flex: 1;
}

.append-slot {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  cursor: pointer;
}

.append-slot :deep(.el-button) {
  height: 32px;
  width: 32px;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.form-hint {
  font-size: 12px;
  color: var(--text-color-secondary);
  margin-top: 4px;
  padding-left: 8px;
  line-height: 1.4;
  width: 100%;
}

.form-hint-inline {
  font-size: 12px;
  color: var(--text-color-secondary);
  line-height: 1.4;
  margin-left: 12px;
}

.select-option-with-tags {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.tags-container {
  display: flex;
  gap: 4px;
}

.slider-with-input {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 16px;
}

.slider-with-input .slider-part {
  flex: 1;
  margin-right: 0;
}

/* 当有 marks 时，增加底部间距以容纳刻度文字 */
.slider-with-input .slider-part:deep(.el-slider__marks) {
  margin-bottom: 12px;
}

/* 当滑块有 marks 时，整个设置项内容区域（包括旁边的按钮）都增加底部边距 */
.setting-item-content:has(.slider-with-input .el-slider__marks) {
  margin-bottom: 20px;
}

.slider-with-input .input-part {
  width: 140px;
}

.slider-with-input .input-part :deep(input) {
  text-align: center;
}

.setting-item-renderer-form-item {
  padding-left: 26px;
}

.setting-item-external :deep(.el-form-item__label) {
  height: auto;
  line-height: 1.5;
  padding-top: 6px;
  overflow-wrap: anywhere;
}

.setting-item-external :deep(.el-form-item__content) {
  min-width: 0;
}

.setting-item-external .setting-item-content {
  flex-wrap: wrap;
}

.setting-item-external .form-hint,
.setting-item-external .form-hint-inline {
  overflow-wrap: anywhere;
}

/* 高亮样式 */
.setting-item-highlight {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary) 10%,
    transparent
  );
  border-radius: 4px;
  transition: background-color 0.3s ease-in-out;
  padding: 4px 8px;
  margin: -4px -8px;
}
.setting-item-renderer-form-item.paired-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(200px, 42%);
  align-items: center;
  gap: 10px 28px;
  padding: 15px 8px;
  margin: 0;
}
.paired-row + .paired-row {
  border-top: 1px solid var(--el-border-color-lighter);
}
.paired-row :deep(> .el-form-item__label) {
  display: block;
  height: auto;
  text-align: left;
  line-height: 1.55;
  padding: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}
.paired-title {
  font-weight: 500;
  color: var(--text-color);
}
.paired-hint {
  display: block;
  color: var(--text-color-secondary);
  font-size: 12px;
  line-height: 1.55;
  margin-top: 4px;
}
.paired-row :deep(> .el-form-item__content) {
  min-width: 0;
}
.paired-row .setting-item-content {
  justify-content: flex-end;
  min-width: 0;
  gap: 16px;
}
.paired-row .setting-item-content :deep(.el-slider) {
  max-width: 268px;
  min-width: 0;
}
.paired-value {
  min-width: 4.5em;
  text-align: right;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.paired-row .slider-with-input {
  max-width: 360px;
}
.paired-row .slider-with-input .input-part {
  width: 116px;
}
.setting-item-renderer-form-item.paired-switch {
  grid-template-columns: 1fr auto;
}
.setting-item-renderer-form-item.paired-wide {
  grid-template-columns: minmax(0, 1fr);
}
.paired-wide .setting-item-content {
  justify-content: flex-start;
}
@container settings-page (max-width: 560px) {
  .setting-item-renderer-form-item.paired-row:not(.paired-switch) {
    grid-template-columns: minmax(0, 1fr);
  }
  .paired-row:not(.paired-switch) .setting-item-content {
    justify-content: flex-start;
  }
  .paired-row .slider-with-input {
    flex-wrap: wrap;
  }
  .paired-row .slider-with-input .slider-part {
    min-width: 84px;
  }
}
</style>
