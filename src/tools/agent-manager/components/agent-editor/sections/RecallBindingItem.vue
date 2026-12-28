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
import { Delete } from "@element-plus/icons-vue";
import { ChevronDown, ChevronRight } from "lucide-vue-next";
import { RecallIcon } from "@aiohub/tool-icons";
import { getIntegerOverrideBounds } from "@/tools/recall/core/retrievalPresetCapabilities";
import { loadBaseMeta } from "@/tools/recall/services/api";
import type {
  RecallPresetId,
  RecallPresetSummary,
} from "@/shared/recall/types/pipeline";
import type { RecallBinding } from "@/shared/agents/types";
import { recallTurnInterval } from "@/shared/recall/retrieval-policy";
import type { RecallEntryIndexItem } from "@/shared/recall/types/recall-collection";

const props = defineProps<{
  binding: RecallBinding;
  expanded: boolean;
  presetSummaries: RecallPresetSummary[];
  defaultPresetId?: RecallPresetId;
}>();

const emit = defineEmits<{
  (e: "toggle-expand"): void;
  (e: "toggle-enabled", value: boolean): void;
  (e: "remove"): void;
}>();

const modeLabel = computed(() => {
  switch (props.binding.when) {
    case "always":
      return "总是检索";
    case "gate":
      return "标签门控";
    case "turn":
      return "轮次常驻";
    case "static":
      return "静态注入";
    default:
      return "总是检索";
  }
});

const macroRef = computed(
  () => `{{recall::collection=${encodeURIComponent(props.binding.recallId)}}}`
);
const isStatic = computed(() => props.binding.when === "static");
const staticRange = computed(() => {
  const params = props.binding.whenParams;
  if (!params) return undefined;
  return params.length === 1 && params[0].toLowerCase() === "all"
    ? "all"
    : "entries";
});
const staticEntries = ref<RecallEntryIndexItem[] | null>();

watch(
  () =>
    props.expanded && isStatic.value && staticRange.value === "entries"
      ? props.binding.recallId
      : undefined,
  async (recallId, _, onCleanup) => {
    staticEntries.value = undefined;
    if (!recallId) return;

    let active = true;
    onCleanup(() => {
      active = false;
    });
    const meta = await loadBaseMeta(recallId);
    if (active) {
      staticEntries.value = meta
        ? meta.entries.filter((entry) => entry.enabled)
        : null;
    }
  },
  { immediate: true }
);
const effectivePresetSummary = computed(() =>
  props.presetSummaries.find(
    (summary) =>
      summary.id === (props.binding.presetId ?? props.defaultPresetId)
  )
);
const presetLabel = computed(() =>
  props.binding.presetId
    ? (effectivePresetSummary.value?.displayName ?? props.binding.presetId)
    : "继承全局预设"
);
const limitOverride = computed(
  () =>
    getIntegerOverrideBounds(effectivePresetSummary.value, "limit") ?? {
      minimum: 1,
      maximum: 100,
    }
);

const setPreset = (presetId: RecallBinding["presetId"] | undefined) => {
  props.binding.presetId = presetId;
  delete props.binding.profile;
};

const setMode = (when: RecallBinding["when"]) => {
  if (when === props.binding.when) return;
  props.binding.when = when;
  props.binding.whenParams = when === "turn" ? ["1"] : undefined;
};

const setStaticRange = (range: string | number | boolean | undefined) => {
  props.binding.whenParams = range === "all" ? ["all"] : [];
};
</script>

<template>
  <div
    class="kb-item"
    :class="{ expanded, disabled: !binding.enabled }"
    data-testid="agent-recall-binding"
    :data-recall-id="binding.recallId"
    :data-binding-enabled="binding.enabled"
  >
    <div class="kb-item-header" @click="emit('toggle-expand')">
      <div class="kb-item-left">
        <el-icon class="expand-icon">
          <ChevronDown v-if="expanded" />
          <ChevronRight v-else />
        </el-icon>
        <el-icon class="kb-icon"><RecallIcon /></el-icon>
        <div class="kb-info">
          <span class="kb-name">{{ binding.recallName }}</span>
          <span class="kb-mode-tag">{{ modeLabel }}</span>
          <span v-if="!isStatic" class="kb-mode-tag">{{ presetLabel }}</span>
        </div>
      </div>
      <div class="kb-item-right" @click.stop>
        <el-tooltip content="移除关联" placement="top" :show-after="500">
          <el-button link :icon="Delete" size="small" @click="emit('remove')" />
        </el-tooltip>
        <el-switch
          :model-value="binding.enabled"
          size="small"
          @change="emit('toggle-enabled', $event as boolean)"
        />
      </div>
    </div>

    <!-- 展开的配置面板 -->
    <transition name="el-zoom-in-top">
      <div v-if="expanded" class="kb-item-config">
        <el-form label-width="80px" label-position="left" size="small">
          <el-form-item label="激活模式">
            <el-select
              :model-value="binding.when ?? 'always'"
              style="width: 100%"
              @update:model-value="setMode"
            >
              <el-option label="总是检索 (always)" value="always" />
              <el-option label="标签门控 (gate)" value="gate" />
              <el-option label="轮次常驻 (turn)" value="turn" />
              <el-option label="静态注入 (static)" value="static" />
            </el-select>
          </el-form-item>

          <el-form-item v-if="!isStatic" label="检索预设">
            <el-select
              :model-value="binding.presetId"
              clearable
              placeholder="继承全局预设"
              style="width: 100%"
              @update:model-value="setPreset"
            >
              <el-option
                v-for="summary in presetSummaries"
                :key="summary.id"
                :label="summary.displayName"
                :value="summary.id"
              />
            </el-select>
            <span v-if="effectivePresetSummary" class="unit-hint">
              {{ effectivePresetSummary.description }}
            </span>
          </el-form-item>

          <!-- gate 模式参数 -->
          <el-form-item v-if="binding.when === 'gate'" label="触发标签">
            <el-select
              v-model="binding.whenParams"
              multiple
              filterable
              allow-create
              default-first-option
              placeholder="输入标签并回车"
              style="width: 100%"
            />
            <span
              v-if="!binding.whenParams?.some((tag) => tag.trim())"
              class="binding-hint"
              role="status"
            >
              选择触发标签后启用门控召回
            </span>
          </el-form-item>

          <!-- turn 模式参数 -->
          <el-form-item v-if="binding.when === 'turn'" label="轮次间隔">
            <el-input-number
              :model-value="recallTurnInterval(binding.whenParams?.[0])"
              :min="1"
              :max="1000"
              :precision="0"
              controls-position="right"
              @change="binding.whenParams = [$event?.toString() || '1']"
            />
          </el-form-item>

          <el-form-item v-if="isStatic" label="注入范围">
            <el-radio-group
              :model-value="staticRange"
              aria-label="注入范围"
              @update:model-value="setStaticRange"
            >
              <el-radio value="all">全部启用条目</el-radio>
              <el-radio value="entries">指定条目</el-radio>
            </el-radio-group>
            <el-select
              v-if="staticRange === 'entries'"
              v-model="binding.whenParams"
              aria-label="指定注入条目"
              :loading="staticEntries === undefined"
              multiple
              filterable
              clearable
              placeholder="选择启用的条目"
              style="width: 100%"
            >
              <el-option
                v-for="entry in staticEntries ?? []"
                :key="entry.id"
                :label="entry.key"
                :value="entry.id"
              />
            </el-select>
            <span
              v-if="staticEntries === null"
              class="binding-hint"
              role="alert"
            >
              条目加载失败，可重新展开关联后重试
            </span>
            <span class="binding-hint">
              静态注入会完整加载选中的启用条目，大量内容会占用对话上下文。
            </span>
            <span
              v-if="!binding.whenParams?.length"
              class="binding-hint"
              role="status"
            >
              {{
                staticRange === "entries"
                  ? "选中条目后启用静态注入"
                  : "选择范围后启用静态注入"
              }}
            </span>
          </el-form-item>

          <el-form-item v-if="!isStatic" label="召回上限">
            <el-input-number
              v-model="binding.limit"
              :min="limitOverride.minimum"
              :max="limitOverride.maximum"
              placeholder="使用全局默认"
              controls-position="right"
            />
            <span class="unit-hint">留空使用全局默认</span>
          </el-form-item>

          <el-form-item v-if="!isStatic" label="最低分数阈值">
            <el-input-number
              v-model="binding.minScore"
              :min="0"
              :max="1"
              :step="0.05"
              :precision="2"
              placeholder="使用全局默认"
              controls-position="right"
            />
            <span class="unit-hint">留空使用全局默认</span>
          </el-form-item>

          <div class="macro-ref-hint">
            <span class="hint-label">宏引用:</span>
            <code class="hint-code">{{ macroRef }}</code>
          </div>
        </el-form>
      </div>
    </transition>
  </div>
</template>

<style scoped>
.kb-item {
  border-bottom: var(--border-width) solid var(--border-color);
}

.kb-item:last-child {
  border-bottom: none;
}

.kb-item.disabled .kb-item-header {
  opacity: 0.6;
}

.kb-item-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  cursor: pointer;
  transition: background 0.2s;
}

.kb-item-header:hover {
  background: rgba(var(--el-color-info-rgb), calc(var(--card-opacity) * 0.06));
}

.kb-item-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.expand-icon {
  font-size: 14px;
  color: var(--el-text-color-secondary);
  flex-shrink: 0;
}

.kb-icon {
  font-size: 16px;
  color: var(--el-color-primary);
  flex-shrink: 0;
}

.kb-info {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.kb-name {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kb-mode-tag {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  background: var(--el-fill-color);
  padding: 1px 6px;
  border-radius: 4px;
  flex-shrink: 0;
}

.kb-item-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.kb-item-config {
  padding: 12px 16px 16px 40px;
  background: rgba(var(--el-color-info-rgb), calc(var(--card-opacity) * 0.04));
  backdrop-filter: blur(var(--ui-blur));
  border-top: var(--border-width) solid var(--border-color);
}

.kb-item-config :deep(.el-form-item) {
  margin-bottom: 12px;
}

.kb-item-config :deep(.el-form-item:last-child) {
  margin-bottom: 0;
}

.unit-hint {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  margin-left: 8px;
  white-space: nowrap;
}

.binding-hint {
  width: 100%;
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.macro-ref-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: rgba(var(--el-color-info-rgb), calc(var(--card-opacity) * 0.08));
  border-radius: 4px;
  margin-top: 8px;
}

.hint-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.hint-code {
  font-family: var(--el-font-family-mono);
  font-size: 12px;
  color: var(--el-color-primary);
  user-select: all;
}
</style>
