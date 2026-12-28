<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { Brain, Dot } from "lucide-vue-next";
import { ElPopover, ElTooltip, ElSlider, ElSwitch } from "element-plus";
import { useThinkingControl } from "../../../composables/input/useThinkingControl";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import { useModelMetadata } from "@/composables/useModelMetadata";
defineProps<{ compact?: boolean }>();
const {
  temporary,
  model,
  type,
  busy,
  resolved,
  maxBudget,
  isDefault,
  valueLabel,
  description,
  setThinking,
  reset,
  effortLabels,
} = useThinkingControl();
const { getModelIcon } = useModelMetadata();
const modelIcon = computed(() =>
  model.value ? getModelIcon(model.value) : null
);
const locked = computed(() => resolved.value.source === "custom");
const active = computed(
  () =>
    !isDefault.value &&
    (type.value === "effort"
      ? resolved.value.effective.reasoningEffort !== "none"
      : resolved.value.effective.thinkingEnabled === true)
);
const budget = computed(
  () =>
    resolved.value.effective.thinkingBudget ?? Math.min(8192, maxBudget.value)
);
const presets = computed(() =>
  [4096, 8192, 16384, 32768].filter((value) => value <= maxBudget.value)
);
const effortOptions = computed(() => [
  { value: "", label: "默认" },
  ...(model.value?.capabilities?.reasoningEffortOptions ?? []).map((value) => ({
    value,
    label: effortLabels[value] ?? value,
  })),
]);
const effortMarks = computed(() =>
  Object.fromEntries(
    effortOptions.value.map((option, index) => [index, option.label])
  )
);
const previewIndex = ref<number>();
const effortIndex = computed(
  () =>
    previewIndex.value ??
    (isDefault.value
      ? 0
      : Math.max(
          0,
          effortOptions.value.findIndex(
            (option) =>
              option.value === resolved.value.effective.reasoningEffort
          )
        ))
);
const effortLabel = (index: number) =>
  effortOptions.value[index]?.label ?? "默认";
const panelLabel = computed(() =>
  type.value === "effort" && !locked.value
    ? effortLabel(effortIndex.value)
    : isDefault.value
      ? "默认"
      : valueLabel.value
);
async function changeEffort(value: number | number[]) {
  const option = effortOptions.value[Number(value)];
  if (option)
    await (option.value
      ? setThinking({ reasoningEffort: option.value })
      : reset());
  previewIndex.value = undefined;
}
const toggle = () =>
  setThinking({
    thinkingEnabled:
      isDefault.value || !resolved.value.effective.thinkingEnabled,
  });
</script>

<template>
  <template v-if="type !== 'none'">
    <el-tooltip
      v-if="type === 'switch'"
      :content="description"
      :show-after="400"
      placement="top"
    >
      <button
        type="button"
        class="thinking-control switch chat-input-thinking"
        data-status-id="thinking-control"
        :class="{
          temporary,
          active,
          default: isDefault,
          off: !isDefault && !active,
        }"
        aria-label="思考开关"
        :aria-pressed="active"
        :disabled="busy"
        @click="toggle"
        @contextmenu.prevent="reset"
      >
        <Brain :size="14" /><Dot v-if="locked" :size="12" />
      </button>
    </el-tooltip>
    <el-popover
      v-else
      placement="top-end"
      trigger="click"
      :width="280"
      :show-arrow="false"
      popper-class="thinking-control-popover"
      popper-style="max-width: calc(100vw - 24px)"
      @hide="previewIndex = undefined"
    >
      <template #reference>
        <button
          type="button"
          class="thinking-control chat-input-thinking"
          data-status-id="thinking-control"
          :class="{ temporary, active, default: isDefault }"
          :title="description"
          :aria-label="`思考强度：${isDefault ? '默认' : valueLabel}`"
          :disabled="busy"
        >
          <Brain :size="14" /><span v-if="!compact">{{
            isDefault ? "默认" : valueLabel
          }}</span
          ><span v-else class="state-dot" :class="{ active }" /><Dot
            v-if="locked"
            :size="12"
          />
        </button>
      </template>
      <div class="thinking-panel">
        <div class="thinking-heading" aria-live="polite">
          <strong :title="description">{{ panelLabel }}</strong>
        </div>
        <div class="thinking-model" :title="model?.name">
          <span class="model-icon" aria-hidden="true">
            <DynamicIcon v-if="modelIcon" :src="modelIcon" />
            <Brain v-else :size="16" />
          </span>
          <span class="model-name">{{ model?.name }}</span>
          <span v-if="temporary" class="temporary-label">临时</span>
        </div>
        <p v-if="locked" class="thinking-description">{{ description }}</p>
        <template v-if="!locked">
          <div v-if="type === 'effort'" class="effort-track">
            <el-slider
              :model-value="effortIndex"
              :min="0"
              :max="Math.max(1, effortOptions.length - 1)"
              :step="1"
              :marks="effortMarks"
              :show-tooltip="false"
              :format-value-text="effortLabel"
              aria-label="思考强度"
              :disabled="busy"
              @update:model-value="previewIndex = Number($event)"
              @change="changeEffort"
            />
          </div>
          <template v-else>
            <div class="budget-header">
              <label
                >启用思考
                <el-switch
                  :model-value="resolved.effective.thinkingEnabled === true"
                  :disabled="busy"
                  aria-label="启用思考"
                  @change="
                    setThinking({
                      thinkingEnabled: Boolean($event),
                      thinkingBudget: budget,
                    })
                  " /></label
              ><button
                type="button"
                class="reset"
                :disabled="busy"
                @click="reset"
              >
                恢复默认
              </button>
            </div>
            <div class="budget-presets">
              <button
                v-for="value in presets"
                :key="value"
                type="button"
                :disabled="busy"
                :class="{
                  selected:
                    !isDefault &&
                    resolved.effective.thinkingEnabled &&
                    budget === value,
                }"
                @click="
                  setThinking({ thinkingEnabled: true, thinkingBudget: value })
                "
              >
                {{ value / 1024 }}k
              </button>
            </div>
            <el-slider
              :model-value="budget"
              :min="Math.min(1024, maxBudget)"
              :max="maxBudget"
              :step="256"
              :disabled="busy"
              aria-label="思考预算"
              class="budget-slider"
              @change="
                setThinking({
                  thinkingEnabled: true,
                  thinkingBudget: Number($event),
                })
              "
            />
            <div class="budget-value">{{ budget.toLocaleString() }} tokens</div>
          </template>
        </template>
      </div>
    </el-popover>
  </template>
</template>

<style scoped>
.thinking-control {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 24px;
  padding: 2px 8px;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--input-bg);
  color: var(--text-color-secondary);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.thinking-control.switch {
  padding: 3px 5px;
  border-radius: 6px;
  background: transparent;
}
.thinking-control.active {
  color: var(--el-color-primary);
  border-color: color-mix(in srgb, var(--el-color-primary) 40%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
.thinking-control.temporary {
  border-color: color-mix(in srgb, var(--el-color-warning) 45%, transparent);
  background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
  color: var(--el-color-warning);
}
.thinking-control.off {
  color: var(--text-color-placeholder);
}
.thinking-control:hover {
  border-color: var(--el-color-primary);
}
button:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
button:disabled {
  cursor: wait;
  opacity: 0.65;
}
.state-dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--text-color-placeholder);
}
.state-dot.active {
  background: currentColor;
}
.thinking-heading {
  text-align: center;
}
.thinking-heading strong {
  color: var(--el-color-primary);
  font-size: 18px;
  font-weight: 600;
  line-height: 26px;
}
.thinking-model {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  margin: 4px 0 14px;
  color: var(--text-color-secondary);
  font-size: 13px;
}
.thinking-model .model-icon {
  flex: 0 0 16px;
  width: 16px;
  height: 16px;
}
.model-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.temporary-label {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--el-color-warning);
}
.thinking-description {
  color: var(--text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
  margin: 8px 0 12px;
  overflow-wrap: anywhere;
}
.effort-track {
  padding: 0 14px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-color) 9%, transparent);
}
.effort-track :deep(.el-slider) {
  --el-slider-height: 24px;
  --el-slider-button-size: 28px;
  --el-slider-main-bg-color: var(--el-color-primary);
  /* 保存时短暂禁用交互，保持轨道颜色稳定。 */
  --el-slider-disabled-color: var(--el-slider-main-bg-color);
  --el-slider-runway-bg-color: transparent;
  --el-slider-stop-bg-color: color-mix(
    in srgb,
    var(--text-color) 28%,
    transparent
  );
  height: 24px;
}
.effort-track :deep(.el-slider__runway) {
  margin: 0;
}
.effort-track :deep(.el-slider__marks) {
  display: none;
}
.effort-track :deep(.el-slider__bar) {
  transform: translateX(-14px);
  padding-left: 14px;
  border-radius: 999px 0 0 999px;
}
.effort-track :deep(.el-slider__stop) {
  top: 9px;
  width: 6px;
  height: 6px;
  transform: translateX(-50%);
}
.effort-track :deep(.el-slider__button-wrapper) {
  display: flex;
  align-items: center;
  justify-content: center;
  top: -6px;
}
.effort-track :deep(.el-slider__button) {
  border: 0;
  background: var(--text-color);
}
.effort-track :deep(.el-slider__button.hover),
.effort-track :deep(.el-slider__button.dragging),
.effort-track :deep(.el-slider__button:hover) {
  transform: none;
}
.effort-track :deep(.el-slider__button-wrapper:focus-visible) {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 3px;
}
.budget-presets {
  display: flex;
  gap: 3px;
}
.budget-presets button {
  flex: 1;
  min-width: 0;
  padding: 6px 2px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: transparent;
  color: var(--text-color-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.budget-presets button.selected {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
.budget-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.budget-header label {
  display: flex;
  align-items: center;
  gap: 10px;
}
.reset {
  color: var(--el-color-primary);
  background: transparent;
  border: 0;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.budget-value {
  text-align: right;
  color: var(--text-color-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.budget-slider {
  --el-slider-runway-bg-color: color-mix(
    in srgb,
    var(--text-color) 9%,
    transparent
  );
}
</style>

<style>
.el-popover.el-popper.thinking-control-popover {
  padding: 16px 18px 14px;
  box-sizing: border-box;
  border: 1px solid var(--border-color);
  border-radius: 20px;
  background: var(--card-bg);
  color: var(--text-color);
  backdrop-filter: blur(var(--ui-blur));
}
</style>
