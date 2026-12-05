<!-- Copyright 2025-2026 miaotouy(Github@miaotouy) -->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import {
  Image,
  Video,
  Mic,
  Music,
  ChevronDown,
  Check,
  Settings,
} from "lucide-vue-next";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import { useModelMetadata } from "@/composables/useModelMetadata";
import {
  useSelectableLlmModels,
  type SelectableLlmModel,
} from "@/composables/useSelectableLlmModels";
import { useSettingsNavigator } from "@/composables/useSettingsNavigator";
import { useMediaGenParameterState } from "../composables/useMediaGenParameterState";

defineProps<{ disabled?: boolean }>();
const visible = ref(false);
const search = ref("");
const triggerRef = ref<HTMLButtonElement>();
const { mediaType, modelCapabilities, selectedModelCombo } =
  useMediaGenParameterState();
const { selectableModels, selectedModelInfo, selectedModelIsSelectable } =
  useSelectableLlmModels({
    modelValue: selectedModelCombo,
    capabilities: modelCapabilities,
  });
const { getModelIcon } = useModelMetadata();
const { navigateToChannels } = useSettingsNavigator();
const types = [
  { id: "image", label: "图片", icon: Image },
  { id: "video", label: "视频", icon: Video },
  { id: "speech", label: "语音", icon: Mic },
  { id: "music", label: "音乐", icon: Music },
] as const;
const activeType = computed(() =>
  types.find((type) => type.id === mediaType.value)!
);
const modelName = computed(
  () =>
    selectedModelInfo.value?.label ||
    selectedModelCombo.value.split(":").slice(1).join(":") ||
    "选择模型"
);
const groups = computed(() => {
  const query = search.value.trim().toLocaleLowerCase();
  const result = new Map<string, SelectableLlmModel[]>();
  for (const item of selectableModels.value) {
    if (
      query &&
      ![item.label, item.model.id, item.group].some((value) =>
        value.toLocaleLowerCase().includes(query)
      )
    )
      continue;
    if (!result.has(item.group)) result.set(item.group, []);
    result.get(item.group)!.push(item);
  }
  return [...result].map(([label, models]) => ({ label, models }));
});
watch([mediaType, visible], () => {
  search.value = "";
});
function closeWithFocus() {
  visible.value = false;
  void nextTick(() => triggerRef.value?.focus({ preventScroll: true }));
}
function select(value: string) {
  selectedModelCombo.value = value;
  closeWithFocus();
}
function goToChannels() {
  visible.value = false;
  void navigateToChannels("llm-service");
}
</script>

<template>
  <el-popover
    v-model:visible="visible"
    trigger="click"
    placement="top-start"
    :width="340"
    :disabled="disabled"
  >
    <template #reference>
      <button
        ref="triggerRef"
        class="model-capsule"
        :class="{ 'is-active': visible }"
        type="button"
        :disabled="disabled"
        :aria-expanded="visible"
        aria-label="选择媒体类型与模型"
        :title="`${activeType.label} · ${modelName}`"
      >
        <component :is="activeType.icon" :size="15" aria-hidden="true" />
        <span class="model-label">{{ modelName }}</span>
        <ChevronDown :size="12" aria-hidden="true" />
      </button>
    </template>
    <div class="model-popover" @keydown.esc.stop.prevent="closeWithFocus">
      <el-radio-group
        v-model="mediaType"
        size="small"
        class="type-switch"
        aria-label="媒体类型"
      >
        <el-radio-button
          v-for="type in types"
          :key="type.id"
          :value="type.id"
          >{{ type.label }}</el-radio-button
        >
      </el-radio-group>
      <el-input
        v-if="selectableModels.length > 8"
        v-model="search"
        size="small"
        placeholder="搜索模型或渠道"
        aria-label="搜索模型或渠道"
        clearable
      />
      <div class="model-list" aria-label="可选生成模型">
        <section v-for="group in groups" :key="group.label">
          <div class="group-label">{{ group.label }}</div>
          <button
            v-for="item in group.models"
            :key="item.value"
            type="button"
            class="model-option"
            :class="{ selected: item.value === selectedModelCombo }"
            :aria-pressed="item.value === selectedModelCombo"
            :title="`${item.label} · ${item.model.id}`"
            @click="select(item.value)"
          >
            <DynamicIcon
              :src="getModelIcon(item.model) || ''"
              :alt="item.label"
              class="model-icon"
              lazy
            />
            <span class="model-name">{{ item.label }}</span>
            <Check
              v-if="item.value === selectedModelCombo"
              :size="15"
              aria-hidden="true"
            />
          </button>
        </section>
        <button
          v-if="selectedModelInfo && !selectedModelIsSelectable"
          type="button"
          class="model-option selected"
          @click="select(selectedModelInfo.value)"
        >
          <DynamicIcon
            :src="getModelIcon(selectedModelInfo.model) || ''"
            :alt="selectedModelInfo.label"
            class="model-icon"
            lazy
          />
          <span class="model-name">{{ selectedModelInfo.label }}</span
          ><small>当前已选</small>
        </button>
        <div v-if="!groups.length" class="empty-models">
          {{
            selectableModels.length
              ? "未找到匹配的模型"
              : "当前类型暂无可用模型"
          }}
        </div>
      </div>
      <button type="button" class="channel-link" @click="goToChannels">
        <Settings :size="14" />前往模型渠道设置
      </button>
    </div>
  </el-popover>
</template>

<style scoped>
.model-capsule {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 220px;
  height: 28px;
  padding: 0 10px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 999px;
  background: color-mix(in srgb, var(--el-fill-color-light) 70%, transparent);
  color: var(--el-text-color-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition:
    background-color 0.2s,
    border-color 0.2s,
    color 0.2s;
}
.model-capsule > svg {
  flex: none;
  color: var(--el-text-color-secondary);
  transition: color 0.2s;
}
.model-label,
.model-option > span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.model-capsule:hover:not(:disabled),
.model-capsule.is-active {
  background: var(--el-fill-color-light);
  border-color: color-mix(in srgb, var(--el-color-primary) 55%, var(--border-color));
}
.model-capsule.is-active {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
}
.model-capsule.is-active > svg {
  color: var(--el-color-primary);
}
.model-capsule:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.model-popover {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.type-switch {
  display: flex;
}
.type-switch :deep(.el-radio-button) {
  flex: 1;
}
.type-switch :deep(.el-radio-button__inner) {
  width: 100%;
}
.model-list {
  max-height: min(300px, 42vh);
  overflow: auto;
  overscroll-behavior: contain;
}
.group-label {
  padding: 7px 6px 4px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
}
.model-option {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-primary);
  text-align: left;
  cursor: pointer;
}
.model-option > .model-name {
  flex: 1;
  min-width: 0;
}
.model-option > svg,
.model-option > small {
  flex: none;
}
.model-icon {
  width: 20px;
  height: 20px;
  flex: none;
}
.model-option:hover,
.model-option.selected {
  background: var(--el-fill-color-light);
  color: var(--el-color-primary);
}
.channel-link {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 6px;
  padding: 10px 0 0;
  border: 0;
  border-top: var(--border-width) solid var(--border-color);
  background: transparent;
  color: var(--el-color-primary);
  cursor: pointer;
}
.empty-models {
  padding: 20px 8px;
  text-align: center;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
button:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}
@container media-composer (max-width: 480px) {
  .model-capsule {
    max-width: min(170px, 42cqi);
  }
}
</style>
