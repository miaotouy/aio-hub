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
import { getOutputTokenInputMax } from "@aiohub/llm-core";
import { outputTokenPresets } from "@/shared/chat/parameter-config";
import { getModelOutputTokenInputMax } from "@/utils/outputTokenLimits";
import { computed, ref, watch } from "vue";
import { useElementSize } from "@vueuse/core";
import { Maximize2 } from "lucide-vue-next";
import {
  type ContextCompressionConfig,
  type ContextCompressionCountUnit,
  DEFAULT_CONTEXT_COMPRESSION_CONFIG,
  DEFAULT_CONTEXT_COMPRESSION_PROMPT,
  CONTINUE_CONTEXT_COMPRESSION_PROMPT,
  contextCompressionPromptFormat,
} from "@/shared/chat/llm";
import { switchCompressionCountUnit } from "@/shared/chat/context-compression-counting";
import { resolveCompressionTokenThreshold } from "@/shared/chat/context-compression-threshold";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import { parseModelCombo } from "@/utils/modelIdUtils";
import BaseDialog from "@/components/common/BaseDialog.vue";
import RichCodeEditor from "@/components/common/RichCodeEditor.vue";

interface Props {
  modelValue: ContextCompressionConfig;
  disabled?: boolean;
  inputBudget?: number;
  modelOutputLimit?: number;
  compactionStatus?: string;
}

interface Emits {
  (e: "update:modelValue", value: ContextCompressionConfig): void;
  (e: "open-tool-settings"): void;
}

const props = withDefaults(defineProps<Props>(), {
  disabled: false,
  modelValue: () => ({}),
});

const emit = defineEmits<Emits>();

// 本地状态，避免直接修改 props
const config = ref<ContextCompressionConfig>({ ...props.modelValue });
const markPromptFormat = (key: "summaryPrompt" | "continueSummaryPrompt") => {
  const formatKey =
    key === "summaryPrompt"
      ? "summaryPromptFormat"
      : "continueSummaryPromptFormat";
  config.value[formatKey] ??= contextCompressionPromptFormat(
    props.modelValue,
    key
  );
};

const countUnit = computed({
  get: () => config.value.countUnit ?? "message",
  set: (unit: ContextCompressionCountUnit) => {
    config.value = switchCompressionCountUnit(config.value, unit);
  },
});
const countsUserTurns = computed(() => countUnit.value === "user-turn");
const countLabel = computed(() =>
  countsUserTurns.value ? "用户回合数" : "消息条数"
);
const countDescription = computed(() =>
  countsUserTurns.value ? "个用户回合" : "条消息"
);
const tokenThresholdMode = computed({
  get: () => config.value.tokenThresholdMode ?? "absolute",
  set: (value: "absolute" | "percentage") => {
    config.value.tokenThresholdMode = value;
    if (value === "percentage") config.value.tokenThresholdPercent ??= 80;
  },
});
const resolvedTokenThreshold = computed(() =>
  resolveCompressionTokenThreshold(config.value, props.inputBudget)
);
const advancedExpanded = ref<string[]>([]);

// 监听 props 变化，同步到本地状态
watch(
  () => props.modelValue,
  (newVal) => {
    // 只有当新值与当前值不同时才更新，避免循环更新
    if (JSON.stringify(newVal) !== JSON.stringify(config.value)) {
      config.value = { ...newVal };
    }
  },
  { deep: true }
);

// 监听本地状态变化，emit 更新
watch(
  config,
  (newVal) => {
    emit("update:modelValue", { ...newVal });
  },
  { deep: true }
);

// 容器尺寸响应式
const containerRef = ref<HTMLElement | null>(null);
const { width: containerWidth } = useElementSize(containerRef);
const isCompact = computed(() => containerWidth.value < 400);

// 摘要模型处理：将对象转换为 profileId:modelId 字符串
const summaryModelValue = computed({
  get: () => {
    if (!config.value.summaryModel) return "";
    return `${config.value.summaryModel.profileId}:${config.value.summaryModel.modelId}`;
  },
  set: (val: string) => {
    if (!val) {
      config.value.summaryModel = undefined;
      return;
    }
    const [profileId, modelId] = parseModelCombo(val);
    if (profileId && modelId) {
      config.value.summaryModel = { profileId, modelId };
    }
  },
});
const summaryModelMode = ref(config.value.summaryModel ? "fixed" : "follow");
const summaryOutputLimit = computed(() =>
  config.value.summaryModel
    ? getModelOutputTokenInputMax(summaryModelValue.value)
    : getOutputTokenInputMax(props.modelOutputLimit)
);
const summaryTokenPresets = computed(() => {
  const limit = summaryOutputLimit.value;
  const presets = outputTokenPresets.filter(({ value }) => value <= limit);
  if (!presets.some(({ value }) => value === limit)) {
    presets.push({ label: "上限", value: limit });
  }
  return presets;
});
const selectedSummaryPreset = computed(
  () =>
    summaryTokenPresets.value.find(
      ({ value }) => value === config.value.summaryMaxTokens
    )?.value
);
watch(
  () => props.modelValue.summaryModel,
  (value, previous) => {
    if (JSON.stringify(value) !== JSON.stringify(previous))
      summaryModelMode.value = value ? "fixed" : "follow";
  }
);
const changeSummaryModelMode = (
  mode: string | number | boolean | undefined
) => {
  if (mode === "follow") config.value.summaryModel = undefined;
};

type PromptKey = "summaryPrompt" | "continueSummaryPrompt";

const getBuiltInPrompt = (key: PromptKey) =>
  key === "summaryPrompt"
    ? DEFAULT_CONTEXT_COMPRESSION_PROMPT
    : CONTINUE_CONTEXT_COMPRESSION_PROMPT;

// 填充内置默认提示词，便于基于默认模板继续修改
const fillBuiltInPrompt = (key?: PromptKey) => {
  if (key) {
    config.value[key] = getBuiltInPrompt(key);
    config.value[
      key === "summaryPrompt"
        ? "summaryPromptFormat"
        : "continueSummaryPromptFormat"
    ] = "structured";
    // 如果弹窗开启且正在编辑该 key，同步更新临时值
    if (promptEditorVisible.value && editingPromptKey.value === key) {
      tempPromptValue.value = getBuiltInPrompt(key);
    }
  } else {
    config.value.summaryPrompt = DEFAULT_CONTEXT_COMPRESSION_PROMPT;
    config.value.continueSummaryPrompt = CONTINUE_CONTEXT_COMPRESSION_PROMPT;
    config.value.summaryPromptFormat = "structured";
    config.value.continueSummaryPromptFormat = "structured";
    if (promptEditorVisible.value) {
      tempPromptValue.value = getBuiltInPrompt(editingPromptKey.value);
    }
  }
};

// 弹窗编辑器相关
const promptEditorVisible = ref(false);
const editingPromptKey = ref<PromptKey>("summaryPrompt");
const tempPromptValue = ref("");
const tempPromptFormat = ref<"legacy" | "structured">("structured");

const editorTitle = computed(() => {
  return editingPromptKey.value === "summaryPrompt"
    ? "编辑摘要提示词 (初始)"
    : "编辑摘要提示词 (续写)";
});

const openPromptEditor = (key: PromptKey) => {
  editingPromptKey.value = key;
  tempPromptValue.value = config.value[key] || "";
  tempPromptFormat.value = contextCompressionPromptFormat(config.value, key);
  promptEditorVisible.value = true;
};

const fillBuiltInPromptInEditor = () => {
  tempPromptValue.value = getBuiltInPrompt(editingPromptKey.value);
  tempPromptFormat.value = "structured";
};

const handleSavePrompt = () => {
  config.value[
    editingPromptKey.value === "summaryPrompt"
      ? "summaryPromptFormat"
      : "continueSummaryPromptFormat"
  ] = tempPromptFormat.value;
  config.value[editingPromptKey.value] = tempPromptValue.value;
  promptEditorVisible.value = false;
};
</script>

<template>
  <div
    class="context-compression-config-panel"
    ref="containerRef"
    :class="{ 'is-compact': isCompact }"
  >
    <el-form label-position="top" :disabled="disabled" size="small">
      <!-- 基础开关 -->
      <div class="config-group">
        <div class="switches-grid">
          <div class="switch-group">
            <div class="switch-row">
              <el-switch v-model="config.enabled" aria-label="启用上下文压缩" />
              <div class="switch-label">
                <span class="label-text">启用上下文压缩</span>
              </div>
            </div>
            <div class="form-helper">
              将较早的历史整理为摘要，供后续对话使用。
            </div>
          </div>

          <div class="switch-group" v-if="config.enabled">
            <div class="switch-row">
              <el-switch
                v-model="config.autoTrigger"
                aria-label="自动触发压缩"
              />
              <div class="switch-label">
                <span class="label-text">自动触发压缩</span>
              </div>
            </div>
            <div class="form-helper">
              接近容量或达到数量阈值时后台整理，摘要就绪后接入下一轮。
            </div>
          </div>
        </div>
      </div>

      <div class="config-group section-group">
        <div class="group-title">模型主动整理（Agent 自主压缩）</div>
        <p class="form-helper">
          {{
            compactionStatus ||
            "开启上下文压缩与 AIO 工具调用后，模型可主动提交交接摘要，继续当前任务。"
          }}
        </p>
        <p class="form-helper">
          与阈值自动触发分别生效。关闭自动触发后仍可主动整理，交接正文由当前模型提供；下方摘要模型用于手动和阈值压缩。
        </p>
        <el-button
          v-if="compactionStatus"
          link
          type="primary"
          @click="emit('open-tool-settings')"
          >前往工具调用设置</el-button
        >
      </div>

      <template v-if="config.enabled">
        <!-- 触发条件 -->
        <div
          v-if="config.autoTrigger !== false"
          class="config-group section-group"
        >
          <div class="group-title">自动压缩条件</div>

          <el-form-item label="触发模式">
            <el-select
              :model-value="config.triggerMode ?? 'token'"
              aria-label="压缩触发模式"
              @update:model-value="config.triggerMode = $event"
            >
              <el-option label="上下文占用" value="token" />
              <el-option :label="countLabel" value="count" />
              <el-option label="任一条件达到" value="both" />
            </el-select>
          </el-form-item>

          <div
            class="threshold-inputs"
            :class="{
              'token-only': (config.triggerMode ?? 'token') === 'token',
            }"
          >
            <el-form-item
              v-if="['token', 'both'].includes(config.triggerMode || 'token')"
              label="上下文触发阈值"
              class="token-threshold-setting"
            >
              <el-radio-group
                v-model="tokenThresholdMode"
                aria-label="Token 阈值单位"
              >
                <el-radio-button value="percentage">百分比</el-radio-button>
                <el-radio-button value="absolute">固定 Token</el-radio-button>
              </el-radio-group>
              <div class="threshold-value">
                <el-input-number
                  v-if="tokenThresholdMode === 'percentage'"
                  :model-value="config.tokenThresholdPercent ?? 80"
                  aria-label="上下文触发百分比"
                  :min="1"
                  :max="100"
                  :precision="0"
                  :step="5"
                  controls-position="right"
                  @update:model-value="
                    config.tokenThresholdPercent = $event ?? 80
                  "
                />
                <el-input-number
                  v-else
                  :model-value="config.tokenThreshold ?? 80000"
                  aria-label="上下文触发 Token 数"
                  :min="1"
                  :precision="0"
                  :step="1000"
                  controls-position="right"
                  @update:model-value="config.tokenThreshold = $event ?? 80000"
                />
                <span class="threshold-unit">{{
                  tokenThresholdMode === "percentage" ? "%" : "Token"
                }}</span>
              </div>
              <div
                class="form-helper"
                v-if="tokenThresholdMode === 'percentage'"
              >
                按当前生效的上下文上限计算，约
                {{ resolvedTokenThreshold.toLocaleString() }}
                Token。切换模型或调整上限时自动更新。
              </div>
              <div class="form-helper" v-else>上下文占用超过此值时触发。</div>
            </el-form-item>

            <el-form-item
              v-if="['count', 'both'].includes(config.triggerMode || 'token')"
              :label="`${countLabel}阈值`"
            >
              <el-input-number
                v-model="config.countThreshold"
                :min="1"
                :precision="0"
                controls-position="right"
                :step="countsUserTurns ? 1 : 5"
                style="width: 100%"
                placeholder="默认: 50"
              />
              <div class="form-helper">
                当历史{{ countLabel }}超过此值时触发
              </div>
            </el-form-item>

            <el-form-item
              :label="countsUserTurns ? '最小历史回合数' : '最小历史条数'"
            >
              <el-input-number
                v-model="config.minHistoryCount"
                :min="1"
                :precision="0"
                controls-position="right"
                :step="1"
                style="width: 100%"
                placeholder="默认: 15"
              />
              <div class="form-helper">
                至少积累指定数量的{{
                  countsUserTurns ? "用户回合" : "历史消息"
                }}后按数量触发；容量保护按实际输入检查。
              </div>
            </el-form-item>
          </div>
        </div>

        <!-- 压缩范围 -->
        <div class="config-group section-group">
          <div class="group-title">计数与手动压缩范围</div>
          <el-form-item label="计数单位" class="count-unit-setting">
            <el-radio-group v-model="countUnit" aria-label="压缩计数单位">
              <el-radio-button value="message">消息条数</el-radio-button>
              <el-radio-button value="user-turn">用户回合</el-radio-button>
            </el-radio-group>
            <div class="form-helper">
              {{
                countsUserTurns
                  ? "一个回合包含用户消息及后续助手回复、工具结果，压缩时保留完整回合。"
                  : "用户消息、助手回复和工具结果各计一条。"
              }}
            </div>
          </el-form-item>
          <div class="two-col">
            <el-form-item
              :label="countsUserTurns ? '保护最近回合' : '保护最近消息'"
            >
              <el-input-number
                v-model="config.protectRecentCount"
                :min="0"
                :precision="0"
                controls-position="right"
                :step="1"
                style="width: 100%"
                placeholder="默认: 10"
              />
              <div class="form-helper">
                手动压缩时，最近 {{ config.protectRecentCount ?? 10 }}
                {{ countDescription }}保持原文。
              </div>
            </el-form-item>

            <el-form-item
              :label="countsUserTurns ? '每次压缩回合数' : '每次压缩条数'"
            >
              <el-input-number
                v-model="config.compressCount"
                :min="1"
                :precision="0"
                controls-position="right"
                :step="1"
                style="width: 100%"
                placeholder="默认: 20"
              />
              <div class="form-helper">
                手动压缩每次最多整理 {{ config.compressCount ?? 20 }}
                {{ countDescription }}，从最早历史开始。
              </div>
            </el-form-item>
          </div>
        </div>

        <!-- 摘要生成 -->
        <div class="config-group section-group">
          <div class="group-title">摘要生成</div>

          <el-form-item label="优先复用对话缓存">
            <el-switch
              :model-value="config.cacheOptimization !== false"
              aria-label="优先复用对话缓存"
              @update:model-value="config.cacheOptimization = !!$event"
            />
            <div class="form-helper">
              同模型压缩时沿用对话前缀、工具和思考设置，在末尾追加整理要求。实际命中取决于渠道缓存；关闭后使用独立摘要参数。
            </div>
          </el-form-item>

          <el-form-item label="摘要模型">
            <el-radio-group
              v-model="summaryModelMode"
              @change="changeSummaryModelMode"
            >
              <el-radio-button value="follow">跟随当前对话模型</el-radio-button>
              <el-radio-button value="fixed">指定摘要模型</el-radio-button>
            </el-radio-group>
            <LlmModelSelector
              v-if="summaryModelMode === 'fixed'"
              v-model="summaryModelValue"
              :disabled="disabled"
              :clearable="false"
            />
            <div class="form-helper">
              {{
                summaryModelMode === "follow"
                  ? "发起压缩时使用当前对话选择的渠道和模型。"
                  : "选择用于生成摘要的渠道和模型。"
              }}
            </div>
          </el-form-item>

          <el-collapse v-model="advancedExpanded" class="summary-advanced">
            <el-collapse-item title="摘要参数与提示词" name="advanced">
              <div class="settings-grid">
                <el-form-item label="摘要节点角色">
                  <el-select
                    v-model="config.summaryRole"
                    placeholder="默认: System"
                    style="width: 100%"
                  >
                    <el-option label="System (系统)" value="system" />
                    <el-option label="Assistant (助手)" value="assistant" />
                    <el-option label="User (用户)" value="user" />
                  </el-select>
                  <div class="form-helper">
                    压缩后的摘要节点将以什么角色插入对话历史
                  </div>
                </el-form-item>

                <el-form-item label="摘要最大 Token 数">
                  <div class="summary-token-controls">
                    <el-input-number
                      v-model="config.summaryMaxTokens"
                      aria-label="摘要最大 Token 数"
                      :min="Math.min(100, summaryOutputLimit)"
                      :max="summaryOutputLimit"
                      :precision="0"
                      :controls="false"
                      :placeholder="
                        String(
                          DEFAULT_CONTEXT_COMPRESSION_CONFIG.summaryMaxTokens
                        )
                      "
                    />
                    <el-select
                      :model-value="selectedSummaryPreset"
                      aria-label="摘要 Token 预设"
                      placeholder="预设"
                      @change="config.summaryMaxTokens = $event"
                    >
                      <el-option
                        v-for="preset in summaryTokenPresets"
                        :key="preset.value"
                        :label="preset.label"
                        :value="preset.value"
                      >
                        {{ preset.label }} · {{ preset.value.toLocaleString() }}
                      </el-option>
                    </el-select>
                  </div>
                  <div class="form-helper">
                    默认 32,768 Token。实际输出受模型上限和剩余上下文限制。
                  </div>
                </el-form-item>
              </div>

              <el-form-item>
                <template #label>
                  <div class="label-with-action">
                    <div class="label-left">
                      <span>摘要提示词模板 (初始)</span>
                      <el-button
                        link
                        type="primary"
                        size="small"
                        @click="fillBuiltInPrompt('summaryPrompt')"
                        style="margin-left: 8px; font-weight: normal"
                      >
                        填充默认
                      </el-button>
                    </div>
                    <el-tooltip
                      content="全屏编辑"
                      placement="top"
                      :show-after="500"
                    >
                      <el-button
                        link
                        type="primary"
                        :icon="Maximize2"
                        @click="openPromptEditor('summaryPrompt')"
                      />
                    </el-tooltip>
                  </div>
                </template>
                <el-input
                  v-model="config.summaryPrompt"
                  @input="markPromptFormat('summaryPrompt')"
                  type="textarea"
                  :rows="4"
                  placeholder="留空使用内置默认提示词，可输入自定义模板..."
                />
                <div class="form-helper">
                  {{
                    contextCompressionPromptFormat(config, "summaryPrompt") ===
                    "legacy"
                      ? "沿用旧模板展开方式，{context} 代表对话内容。点击“填充默认”可切换到结构化历史。"
                      : "历史消息放在前面，本段要求追加在末尾。留空使用内置要求。"
                  }}
                </div>
              </el-form-item>

              <el-form-item>
                <template #label>
                  <div class="label-with-action">
                    <div class="label-left">
                      <span>摘要提示词模板 (续写)</span>
                      <el-button
                        link
                        type="primary"
                        size="small"
                        @click="fillBuiltInPrompt('continueSummaryPrompt')"
                        style="margin-left: 8px; font-weight: normal"
                      >
                        填充默认
                      </el-button>
                    </div>
                    <el-tooltip
                      content="全屏编辑"
                      placement="top"
                      :show-after="500"
                    >
                      <el-button
                        link
                        type="primary"
                        :icon="Maximize2"
                        @click="openPromptEditor('continueSummaryPrompt')"
                      />
                    </el-tooltip>
                  </div>
                </template>
                <el-input
                  v-model="config.continueSummaryPrompt"
                  @input="markPromptFormat('continueSummaryPrompt')"
                  type="textarea"
                  :rows="4"
                  placeholder="留空使用内置默认提示词，可输入自定义模板..."
                />
                <div class="form-helper">
                  {{
                    contextCompressionPromptFormat(
                      config,
                      "continueSummaryPrompt"
                    ) === "legacy"
                      ? "沿用旧模板展开方式，{previous_summary} 代表旧摘要，{context} 代表新内容。点击“填充默认”可切换格式。"
                      : "已有摘要随历史一起提供，要求生成完整的新摘要。"
                  }}
                </div>
              </el-form-item>

              <div class="prompt-actions">
                <el-button
                  link
                  type="primary"
                  size="small"
                  @click="fillBuiltInPrompt"
                >
                  填充所有内置默认提示词
                </el-button>
              </div>
            </el-collapse-item>
          </el-collapse>
        </div>
      </template>
    </el-form>

    <!-- 提示词编辑弹窗 -->
    <BaseDialog
      v-model="promptEditorVisible"
      :title="editorTitle"
      width="80vw"
      height="75vh"
    >
      <div class="prompt-editor-container">
        <div class="editor-helper" v-if="tempPromptFormat === 'structured'">
          历史消息放在前面，本段要求追加在末尾。已有摘要随历史一起提供。
        </div>
        <div
          class="editor-helper"
          v-else-if="editingPromptKey === 'summaryPrompt'"
        >
          使用 <code>{context}</code> 代表对话内容。
        </div>
        <div class="editor-helper" v-else>
          使用 <code>{previous_summary}</code> 代表旧摘要，<code
            >{context}</code
          >
          代表新内容。
        </div>
        <div class="editor-main">
          <RichCodeEditor
            v-model="tempPromptValue"
            language="markdown"
            editor-type="codemirror"
            :line-numbers="true"
          />
        </div>
      </div>
      <template #footer>
        <div class="dialog-footer">
          <el-button
            link
            type="primary"
            @click="fillBuiltInPromptInEditor"
            style="margin-right: auto"
          >
            填充内置默认值
          </el-button>
          <el-button @click="promptEditorVisible = false">取消</el-button>
          <el-button type="primary" @click="handleSavePrompt"
            >保存修改</el-button
          >
        </div>
      </template>
    </BaseDialog>
  </div>
</template>

<style scoped>
.context-compression-config-panel {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
}

.config-group {
  box-sizing: border-box;
}

.section-group {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid var(--border-color-light);
}

.group-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 12px;
  color: var(--el-text-color-primary);
}

.switches-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}

.switch-row {
  display: flex;
  flex-direction: row-reverse;
  justify-content: space-between;
  align-items: center;
  padding: 4px 0;
  gap: 8px;
}

.switch-label {
  display: flex;
  align-items: center;
  gap: 6px;
}

.label-text {
  font-size: 14px;
  color: var(--el-text-color-regular);
}

.threshold-inputs,
.settings-grid,
.two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
}
.context-compression-config-panel.is-compact .threshold-inputs,
.context-compression-config-panel.is-compact .settings-grid,
.context-compression-config-panel.is-compact .two-col {
  grid-template-columns: 1fr;
}

.token-threshold-setting {
  grid-column: 1 / -1;
}

.threshold-inputs.token-only > :last-child {
  grid-column: 1 / -1;
}

.threshold-value {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.threshold-value .el-input-number {
  flex: 1;
  min-width: 0;
}

.threshold-unit {
  min-width: 36px;
  color: var(--text-color-secondary);
  font-size: 12px;
}

.summary-advanced {
  border: 0;
  --el-collapse-header-bg-color: transparent;
  --el-collapse-content-bg-color: transparent;
}

.summary-advanced :deep(.el-collapse-item__header) {
  height: 36px;
  color: var(--text-color-secondary);
  border: 0;
}

.summary-advanced :deep(.el-collapse-item__wrap) {
  border: 0;
}

.summary-advanced :deep(.el-collapse-item__content) {
  padding: 12px 0 0;
}

:deep(.el-form-item) {
  min-width: 0;
  margin-bottom: 12px;
}

:deep(.el-form-item__label) {
  line-height: 20px;
  margin-bottom: 6px;
}

:deep(.el-select) {
  width: 100%;
}

.prompt-actions {
  margin-top: -8px;
  margin-bottom: 8px;
  display: flex;
  justify-content: flex-end;
}

.summary-token-controls {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 84px;
  gap: 8px;
  width: 100%;
}

.summary-token-controls .el-input-number {
  width: 100%;
}

.label-with-action {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
}

.label-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
}

.dialog-footer {
  display: flex;
  align-items: center;
  width: 100%;
}

.prompt-editor-container {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
  overflow: hidden; /* 防止双重滚动 */
}

.editor-main {
  flex: 1;
  min-height: 0;
}

.editor-helper {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  padding: 8px;
  background-color: var(--el-fill-color-lighter);
  border-radius: 4px;
}

.count-unit-setting .form-helper {
  width: 100%;
}

.form-helper {
  width: 100%;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
  line-height: 1.4;
}

code {
  background-color: var(--el-fill-color-light);
  padding: 2px 4px;
  border-radius: 4px;
  font-family: monospace;
}
</style>
