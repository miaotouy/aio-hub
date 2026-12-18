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
  plannerPrompt,
  planningGrid,
  parseProposal,
} from "../utils/sheetPlanner";
import {
  sheetMarker,
  readGrid,
  fillSheet,
  gridConflict,
} from "../utils/sheetPlan";
import type { SheetDraft } from "../sheetPresets";
import { computed, ref, watch, onUnmounted } from "vue";
import { useMediaGenStore } from "../stores/mediaGenStore";
import { MEDIA_GENERATOR_TARGET_LANG_OPTIONS } from "../config";
import { useLlmRequest } from "@/composables/useLlmRequest";
import { formatLlmErrorMessage } from "@/llm-apis/error-diagnostics";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { parseModelCombo } from "@/utils/modelIdUtils";
import { customMessage } from "@/utils/customMessage";
import { createModuleLogger } from "@/utils/logger";
import InputPanelLayout from "@/components/common/input-panel/InputPanelLayout.vue";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import { type MediaTaskType } from "../types";
import type { LlmMessage, LlmMessageContent } from "@/llm-apis/common";
import { Info } from "lucide-vue-next";

const logger = createModuleLogger("media-generator/PromptOptimizePanel");

const props = defineProps<{
  promptText: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: "planned", text: string, draft: SheetDraft): void;
  (e: "apply", value: string): void;
  (e: "cancel"): void;
}>();

const store = useMediaGenStore();
const { sendRequest } = useLlmRequest();
const { getProfileById, enabledProfiles } = useLlmProfiles();

const MEDIA_TYPE_LABELS: Record<MediaTaskType, string> = {
  image: "图片",
  video: "视频",
  speech: "语音",
  music: "音乐",
};

const activeTypeLabel = computed(
  () => MEDIA_TYPE_LABELS[store.currentConfig.activeType] || "媒体"
);

// 提示词优化逻辑
const isOptimizing = ref(false);
let requestController: AbortController | undefined;
onUnmounted(() => requestController?.abort());
const optimizedResult = ref("");
const optimizeError = ref("");
const optimizeModelId = ref("");
const optimizePrompt = ref("");
const optimizeMode = ref<"optimize" | "translate" | "optimize_translate">(
  "optimize"
);
const optimizeTargetLang = ref("");
const manual = ref(false),
  useTextSize = ref(false);
const canPlan = computed(
  () =>
    store.currentConfig.activeType === "image" &&
    optimizeMode.value !== "translate"
);
const automatic = computed(
  () => !!store.sheetDraft || props.promptText.includes(sheetMarker)
);
const planning = computed(
  () => canPlan.value && (automatic.value || manual.value)
);
const size = computed(() => readGrid(props.promptText));
const conflict = computed(() =>
  gridConflict(props.promptText, store.sheetDraft)
);
const proposal = ref<ReturnType<typeof parseProposal>>();
const source = ref("");
const currentSource = computed(() =>
  JSON.stringify([props.promptText, store.sheetDraft])
);
const changed = computed(
  () => !!proposal.value && source.value !== currentSource.value
);
const reviewed = ref(false);
watch(currentSource, () => {
  reviewed.value = false;
  useTextSize.value = false;
});
function useLocal() {
  try {
    const d = planningGrid(
      props.promptText,
      store.sheetDraft,
      useTextSize.value
    );
    fillSheet(d);
    emit("planned", props.promptText.split(sheetMarker).join("").trim(), d);
  } catch (e) {
    customMessage.warning((e as Error).message);
  }
}

// 仅当模型在当前启用的渠道中真实存在时才视为有效，避免展示已失效的 combo 原文
const resolveAvailableModelCombo = (combo?: string) => {
  if (!combo) return "";
  const [profileId, modelId] = parseModelCombo(combo);
  if (!profileId || !modelId) return "";
  const profile = enabledProfiles.value.find((item) => item.id === profileId);
  if (!profile || !profile.models.some((item) => item.id === modelId))
    return "";
  return combo;
};

const optimizeModelCombo = computed({
  get: () => resolveAvailableModelCombo(optimizeModelId.value),
  set: (value: string) => {
    const combo = value || "";
    optimizeModelId.value = combo;
    // 同步回全局设置，避免重开面板时回退到旧值/失效值
    if (store.settings.promptOptimization) {
      store.settings.promptOptimization.modelCombo = combo;
    }
  },
});

const currentOptimizationConfig = computed(() => {
  const config = store.settings.promptOptimization;
  const activeType = store.currentConfig.activeType;

  return {
    ...config,
    prompt:
      config.promptsByType?.[activeType] ||
      config.prompt ||
      config.promptsByType?.image ||
      "",
  };
});

// 当前输入框中可作参考的图片附件
const referenceImages = computed(() =>
  store.attachments.filter(
    (asset) =>
      asset.type === "image" &&
      (asset.importStatus === undefined || asset.importStatus === "complete")
  )
);

// 判断优化模型是否支持视觉输入
const optimizeModelSupportsVision = computed(() => {
  const modelCombo = optimizeModelCombo.value;
  if (!modelCombo) return false;
  const [profileId, modelId] = parseModelCombo(modelCombo);
  if (!profileId || !modelId) return false;
  const profile = getProfileById(profileId);
  const model = profile?.models.find((item) => item.id === modelId);
  return model?.capabilities?.vision === true;
});

const canReferenceImages = computed(
  () => optimizeMode.value !== "translate" && optimizeModelSupportsVision.value
);

// 保留用户偏好，开关展示当前模型和处理模式下的实际可用状态。
const includeReferenceImages = computed({
  get: () =>
    canReferenceImages.value &&
    (store.settings.promptOptimization.includeReferenceImages ?? true),
  set: (value: boolean) => {
    store.settings.promptOptimization.includeReferenceImages = value;
  },
});

const shouldIncludeReferenceImages = computed(
  () => includeReferenceImages.value && referenceImages.value.length > 0
);

const referenceImageHint = computed(() => {
  if (optimizeMode.value === "translate") return "仅翻译当前提示词";
  if (!optimizeModelCombo.value) return "请选择优化模型";
  if (!optimizeModelSupportsVision.value) return "当前模型仅处理文本";
  if (!includeReferenceImages.value) return "仅使用当前提示词和附加要求";
  if (!referenceImages.value.length) return "添加图片后可作为优化参考";
  return `将参考 ${referenceImages.value.length} 张附件图片`;
});

const referenceImageUnavailable = computed(
  () =>
    optimizeMode.value !== "translate" &&
    !!optimizeModelCombo.value &&
    !optimizeModelSupportsVision.value
);

const targetLangOptions = computed(() => {
  const configuredList = currentOptimizationConfig.value.targetLangList?.length
    ? currentOptimizationConfig.value.targetLangList
    : MEDIA_GENERATOR_TARGET_LANG_OPTIONS.map((option) => option.value);

  return configuredList.map((value) => {
    const preset = MEDIA_GENERATOR_TARGET_LANG_OPTIONS.find(
      (option) => option.value === value
    );
    return preset || { label: value, value };
  });
});

const resolveDefaultTargetLang = () => {
  const config = currentOptimizationConfig.value;
  const fallback = "English";
  const values = targetLangOptions.value.map((option) => option.value);
  if (config.defaultTargetLang && values.includes(config.defaultTargetLang)) {
    return config.defaultTargetLang;
  }
  return values.includes(fallback) ? fallback : values[0] || fallback;
};

const resetOptimizeDraft = () => {
  proposal.value = undefined;
  manual.value = false;
  useTextSize.value = false;
  optimizePrompt.value = "";
  optimizedResult.value = "";
  optimizeError.value = "";
  optimizeMode.value = "optimize";
  optimizeTargetLang.value = resolveDefaultTargetLang();
};

// 初始化优化配置：模型选择单独同步，避免面板内改动触发草稿重置
watch(
  () => store.settings.promptOptimization?.modelCombo,
  (modelCombo) => {
    logger.debug("同步优化模型选择", {
      modelCombo: modelCombo || "",
      resolvedCombo: resolveAvailableModelCombo(modelCombo || ""),
    });
    optimizeModelId.value = modelCombo || "";
  },
  { immediate: true }
);

watch(
  () => [
    store.settings.promptOptimization?.defaultTargetLang,
    store.settings.promptOptimization?.targetLangList?.join(","),
    store.currentConfig.activeType,
  ],
  () => {
    resetOptimizeDraft();
  },
  { immediate: true }
);

const buildOptimizationPrompt = (template: string, text: string) => {
  const type = store.currentConfig.activeType;
  const typeLabel = activeTypeLabel.value;
  const hasTextPlaceholder = template.includes("{text}");
  const rendered = template
    .replace(/\{text\}/g, text)
    .replace(/\{type\}/g, type)
    .replace(/\{typeLabel\}/g, typeLabel);

  if (hasTextPlaceholder) return rendered;
  return `${rendered}\n\n## 用户输入\n${text}`;
};

// 读取参考图并转为多模态内容（仅视觉模型）
const buildReferenceImageContents = async (): Promise<LlmMessageContent[]> => {
  const contents: LlmMessageContent[] = [];
  for (const asset of referenceImages.value) {
    try {
      if (!asset.path) continue;
      const base64 = await assetManagerEngine.getAssetBase64(asset.path);
      if (!base64) continue;
      contents.push({ type: "image", imageBase64: base64 });
    } catch (error) {
      logger.warn("读取参考图失败，跳过该图片", {
        error,
        assetId: asset.id,
        path: asset.path,
      });
    }
  }
  return contents;
};

const handleOptimizePrompt = async () => {
  if (props.disabled || isOptimizing.value) return;
  if (!props.promptText.trim() && !planning.value) {
    logger.warn("提示词优化被中断：输入框内容为空");
    customMessage.warning("请先输入需要处理的提示词");
    return;
  }

  const config = currentOptimizationConfig.value;
  const modelCombo = optimizeModelCombo.value;

  if (!modelCombo) {
    logger.warn("提示词优化被中断：未选择优化模型", {
      rawOptimizeModelId: optimizeModelId.value,
    });
    customMessage.warning("请先选择优化模型");
    return;
  }

  const [profileId, modelId] = parseModelCombo(modelCombo);
  if (!profileId || !modelId) {
    logger.warn("提示词优化被中断：优化模型 combo 无法解析", { modelCombo });
    customMessage.warning("优化模型配置无效");
    return;
  }

  const controller = new AbortController();
  requestController = controller;
  isOptimizing.value = true;
  proposal.value = undefined;
  reviewed.value = false;
  source.value = currentSource.value;
  optimizedResult.value = "";
  optimizeError.value = "";
  try {
    let finalPrompt = "";
    const targetLang = optimizeTargetLang.value || resolveDefaultTargetLang();

    const grid = planning.value
      ? planningGrid(
          props.promptText,
          store.sheetDraft,
          conflict.value && useTextSize.value
        )
      : undefined;
    if (grid) {
      finalPrompt = plannerPrompt(
        grid,
        props.promptText,
        optimizeMode.value === "optimize_translate" ? targetLang : undefined
      );
    } else if (optimizeMode.value === "translate") {
      // 仅翻译模式
      finalPrompt = (config.translationPrompt || "")
        .replace(/\{text\}/g, props.promptText)
        .replace(/\{targetLang\}/g, targetLang);
    } else {
      // 优化模式或优化并翻译模式
      finalPrompt = buildOptimizationPrompt(config.prompt, props.promptText);
      if (optimizeMode.value === "optimize_translate") {
        finalPrompt += `\n\n## 输出语言\n请将最终优化后的提示词输出为 ${targetLang}。如果上方模板中的输出语言要求与本要求冲突，以本要求为准。仅输出最终提示词，禁止解释。`;
      }
    }

    if (optimizePrompt.value.trim()) {
      finalPrompt += `\n\n附加要求：${optimizePrompt.value.trim()}`;
    }

    logger.info("开始提示词优化", {
      mode: optimizeMode.value,
      targetLang,
      profileId,
      modelId,
      activeType: store.currentConfig.activeType,
      inputLength: props.promptText.length,
      hasExtraRequirement: !!optimizePrompt.value.trim(),
      promptTemplateLength: config.prompt?.length || 0,
      templateHasPlaceholder: config.prompt?.includes("{text}") ?? false,
      supportsVision: optimizeModelSupportsVision.value,
      includeReferenceImages: shouldIncludeReferenceImages.value,
      referenceImageCount: referenceImages.value.length,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
    });

    if (optimizeMode.value !== "translate" && !config.prompt?.trim()) {
      logger.warn("提示词优化模板为空，将仅提交用户原文", {
        activeType: store.currentConfig.activeType,
      });
    }

    logger.debug("提示词优化最终提示词已构建", {
      finalPromptLength: finalPrompt.length,
      finalPrompt,
    });

    // 按用户偏好与模型能力提供参考图；纯翻译仅处理文本。
    let messages: LlmMessage[];
    if (shouldIncludeReferenceImages.value) {
      const imageContents = await buildReferenceImageContents();
      logger.info("视觉优化模式：参考图内容构建完成", {
        requested: referenceImages.value.length,
        resolved: imageContents.length,
      });
      messages =
        imageContents.length > 0
          ? [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: "以下是用户添加的参考图，优化提示词时请结合参考图的内容与风格：",
                  },
                  ...imageContents,
                  { type: "text", text: finalPrompt },
                ],
              },
            ]
          : [{ role: "user", content: finalPrompt }];
    } else {
      messages = [{ role: "user", content: finalPrompt }];
    }

    if (controller.signal.aborted) return;
    let streamed = "";
    const response = await sendRequest({
      textResult: grid
        ? undefined
        : {
            name: "optimized_prompt",
            field: "prompt",
            description: "按任务要求优化或翻译后的完整提示词正文",
          },
      signal: controller.signal,
      profileId,
      modelId,
      messages,
      stream: true,
      onStream: (chunk) => {
        if (controller.signal.aborted) return;
        if (grid) streamed += chunk;
        else optimizedResult.value += chunk;
      },
      temperature: config.temperature,
      maxTokens: config.maxTokens,
      inspectorContext: {
        toolName: "media-generator",
        purpose: `prompt-optimization:${store.currentConfig.activeType}`,
      },
    });

    if (controller.signal.aborted) return;
    if (grid && (response?.content || streamed)) {
      proposal.value = parseProposal(response?.content || streamed, grid);
      optimizedResult.value = proposal.value.prompt;
    } else if (response && response.content) {
      optimizedResult.value = response.content;
      logger.info("提示词优化完成", {
        contentLength: response.content.length,
        finishReason: response.finishReason,
        reasoningContentLength: response.reasoningContent?.length || 0,
        usage: response.usage,
      });
    } else {
      logger.warn("提示词优化返回内容为空", {
        hasResponse: !!response,
        finishReason: response?.finishReason,
        reasoningContentLength: response?.reasoningContent?.length || 0,
        usage: response?.usage,
      });
      optimizeError.value = "模型未返回有效内容，请重试或更换优化模型";
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    optimizedResult.value = "";
    logger.error("提示词优化失败", error);
    optimizeError.value = formatLlmErrorMessage(error);
    customMessage.error(`提示词优化失败：${optimizeError.value}`);
  } finally {
    requestController = undefined;
    isOptimizing.value = false;
  }
};

const applyOptimizedPrompt = (textOnly = false) => {
  if (props.disabled || isOptimizing.value) return;
  if (proposal.value && !textOnly) {
    if (proposal.value.problems.length || (changed.value && !reviewed.value))
      return;
    emit("planned", proposal.value.prompt, proposal.value.draft);
    resetOptimizeDraft();
    return;
  }
  if (optimizedResult.value) {
    logger.info("应用优化结果", {
      contentLength: optimizedResult.value.length,
      activeType: store.currentConfig.activeType,
    });
    emit("apply", optimizedResult.value);
    resetOptimizeDraft();
  } else {
    logger.warn("应用优化结果被忽略：结果为空");
  }
};

const regenerateOptimize = () => {
  logger.debug("重置优化结果以重新生成");
  proposal.value = undefined;
  optimizedResult.value = "";
  optimizeError.value = "";
};

const cancelOptimize = () => {
  logger.debug("取消提示词优化");
  requestController?.abort();
  emit("cancel");
  resetOptimizeDraft();
};

defineExpose({
  isOptimizing,
  resetOptimizeDraft,
});
</script>

<template>
  <InputPanelLayout
    class="optimize-panel"
    :class="{ 'has-result': optimizedResult && !proposal }"
  >
    <template #controls>
      <div class="optimize-controls">
        <div class="form-item model-form-item">
          <label>优化模型</label>
          <LlmModelSelector
            v-model="optimizeModelCombo"
            placeholder="选择优化模型"
            :capabilities="{ embedding: false, rerank: false }"
            :teleported="true"
            popper-class="optimize-model-popper"
          />
        </div>

        <div class="form-item">
          <label>处理模式</label>
          <el-select
            v-model="optimizeMode"
            aria-label="处理模式"
            :disabled="isOptimizing || !!proposal"
          >
            <el-option label="仅优化" value="optimize" />
            <el-option label="仅翻译" value="translate" />
            <el-option label="优化并翻译" value="optimize_translate" />
          </el-select>
        </div>

        <div
          v-if="optimizeMode !== 'optimize'"
          class="form-item language-form-item"
        >
          <label>目标语言</label>
          <el-select
            v-model="optimizeTargetLang"
            class="translation-select"
            placeholder="选择目标语言"
            :teleported="true"
            popper-class="optimize-language-popper"
          >
            <el-option
              v-for="option in targetLangOptions"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
        </div>
      </div>
    </template>
    <div
      class="optimize-form"
      :class="{ 'has-result': optimizedResult && !proposal }"
    >
      <div class="plan-controls" v-if="canPlan && !proposal">
        <label
          ><input
            type="checkbox"
            :checked="planning"
            :disabled="automatic || isOptimizing"
            @change="manual = !manual"
          />规划表情宫格</label
        >
        <template v-if="planning"
          ><select
            v-if="conflict && store.sheetDraft && size"
            v-model="useTextSize"
            aria-label="选择宫格尺寸"
            :disabled="isOptimizing"
          >
            <option :value="false">
              沿用草稿 {{ store.sheetDraft.rows }} × {{ store.sheetDraft.cols }}
            </option>
            <option :value="true">
              采用正文 {{ size.rows }} × {{ size.cols }}，保留重叠格
            </option>
          </select>
          <span v-else
            >{{ store.sheetDraft?.rows ?? size?.rows ?? 3 }} ×
            {{ store.sheetDraft?.cols ?? size?.cols ?? 3 }} · 保留锁定格</span
          >
          <el-button
            link
            :disabled="isOptimizing || props.disabled"
            @click="useLocal"
            >本地填空</el-button
          ></template
        >
      </div>
      <div v-if="!proposal" class="form-item">
        <label>附加要求 (可选)</label>
        <el-input
          v-model="optimizePrompt"
          type="textarea"
          :rows="3"
          placeholder="输入额外的指令，例如：'增加赛博朋克风格' 或 '强调光影对比'..."
        />
      </div>

      <section v-if="proposal" class="proposal">
        <div v-if="changed" class="warning">
          正文或宫格已变更。当前：{{ props.promptText }} ·
          {{ store.sheetDraft?.cells.map((c) => c.name || "空").join("、")
          }}<label
            ><input
              type="checkbox"
              v-model="reviewed"
            />已核对，采用下方草案</label
          >
        </div>
        <div v-if="proposal.problems.length" class="warning" role="alert">
          {{ proposal.problems.join("；") }}
        </div>
        <div>{{ proposal.prompt }}</div>
        <div
          class="proposal-grid"
          :style="{
            gridTemplateColumns:
              'repeat(' + proposal.draft.cols + ',minmax(94px,1fr))',
          }"
        >
          <div v-for="(c, i) in proposal.draft.cells" :key="i">
            <strong
              >{{ i + 1 }} · {{ c.name || "待填" }}
              {{ c.locked ? "（锁定）" : "" }}</strong
            ><br />{{ c.description
            }}<span v-if="c.caption">「{{ c.caption }}」</span>
          </div>
        </div>
      </section>
      <div v-else-if="optimizedResult" class="optimize-result">
        <label>优化结果</label>
        <div class="result-content">
          {{ optimizedResult }}
        </div>
      </div>

      <el-alert
        v-else-if="optimizeError"
        class="optimize-error"
        type="error"
        title="优化失败"
        :closable="false"
        show-icon
      >
        {{ optimizeError }}
      </el-alert>
    </div>
    <template #footer>
      <div class="optimize-footer">
        <div class="form-tip">
          <el-switch
            v-model="includeReferenceImages"
            aria-label="参考附件图片"
            active-text="参考附件图片"
            size="small"
            :disabled="props.disabled || isOptimizing || !canReferenceImages"
          />
          <span
            class="reference-status"
            :class="{ 'is-warning': referenceImageUnavailable }"
            role="status"
            aria-live="polite"
          >
            {{ referenceImageHint }}
          </span>
          <el-tooltip
            :content="
              referenceImageUnavailable
                ? '选择支持视觉的优化模型后，可结合附件图片优化提示词'
                : referenceImageHint
            "
            placement="top"
            :trigger="['hover', 'focus']"
            :show-after="300"
          >
            <button
              type="button"
              class="reference-help"
              aria-label="参考附件图片说明"
            >
              <el-icon><Info /></el-icon>
            </button>
          </el-tooltip>
        </div>
        <div class="form-actions">
          <template v-if="(!optimizedResult && !proposal) || isOptimizing">
            <el-button size="small" @click="cancelOptimize">取消</el-button>
            <el-button
              size="small"
              type="primary"
              :loading="isOptimizing"
              :disabled="
                props.disabled ||
                !optimizeModelCombo ||
                (!props.promptText.trim() && !planning)
              "
              @click="handleOptimizePrompt"
            >
              开始优化
            </el-button>
          </template>
          <template v-else>
            <el-button
              size="small"
              :disabled="props.disabled"
              @click="proposal ? handleOptimizePrompt() : regenerateOptimize()"
              >{{ proposal ? "换一批" : "重新生成" }}</el-button
            >
            <el-button
              v-if="proposal?.problems.length"
              size="small"
              @click="useLocal"
              >本地填空</el-button
            >
            <el-button
              v-if="proposal && optimizedResult"
              size="small"
              @click="applyOptimizedPrompt(true)"
              >仅采用正文</el-button
            >
            <el-button
              size="small"
              type="primary"
              :disabled="
                props.disabled ||
                !!proposal?.problems.length ||
                (changed && !reviewed)
              "
              @click="applyOptimizedPrompt()"
            >
              确认并应用
            </el-button>
          </template>
        </div>
      </div>
    </template>
  </InputPanelLayout>
</template>

<style scoped>
.plan-controls,
.proposal {
  font-size: 12px;
  color: var(--text-color);
}
.plan-controls {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}
.plan-controls select {
  color: inherit;
  background: var(--input-bg);
  border: 1px solid var(--border-color);
}
.proposal-grid {
  display: grid;
  gap: 6px;
  overflow: auto;
  margin-top: 8px;
}
.proposal-grid > div {
  padding: 6px;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  overflow-wrap: anywhere;
}
.warning {
  color: var(--el-color-warning);
  margin-bottom: 6px;
}
.optimize-panel :deep(.panel-controls) {
  max-height: max(64px, calc(var(--input-panel-max-height, 260px) - 100px));
  overflow-y: auto;
}

.optimize-panel {
  container: optimize-panel / inline-size;
}

.optimize-controls {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: 8px 16px;
}

.optimize-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
}

.form-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.form-item label {
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-regular);
}

.optimize-result {
  display: flex;
  flex-direction: column;
  min-height: 0;
  gap: 8px;
}

.optimize-result label {
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-regular);
}

.optimize-error {
  align-items: flex-start;
}

.optimize-error :deep(.el-alert__content) {
  word-break: break-word;
}

.result-content {
  min-height: 0;
  padding: 5px 11px;
  box-sizing: border-box;
  background-color: var(--el-fill-color-blank);
  border-radius: var(--el-input-border-radius, var(--el-border-radius-base));
  box-shadow: 0 0 0 1px var(--el-border-color) inset;
  font-size: 14px;
  line-height: 1.6;
  color: var(--el-text-color-primary);
  white-space: pre-wrap;
  word-break: break-word;
}

@container optimize-panel (min-width: 680px) {
  .optimize-controls > .form-item {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
  }

  .optimize-controls > .form-item > label {
    line-height: 32px;
    white-space: nowrap;
  }

  .optimize-controls > .form-item > :not(label) {
    min-width: 0;
  }

  .has-result :deep(.panel-body) {
    display: flex;
    overflow: hidden;
  }

  .optimize-form.has-result {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-template-rows: minmax(0, 1fr);
    overflow: hidden;
  }

  .optimize-form.has-result > .form-item {
    grid-column: 1;
    grid-row: 1;
    min-height: 0;
  }

  .optimize-form.has-result > .optimize-result {
    grid-column: 2;
    grid-row: 1;
    overflow: hidden;
  }

  .optimize-form.has-result > .form-item :deep(.el-textarea) {
    flex: 1;
    min-height: 0;
    display: flex;
  }

  .optimize-form.has-result > .form-item :deep(.el-textarea__inner) {
    height: 100%;
    min-height: 0 !important;
    resize: none;
  }

  .optimize-form.has-result .result-content {
    flex: 1;
    overflow-y: auto;
    overflow-wrap: anywhere;
  }
}

.optimize-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
}

.form-tip {
  display: flex;
  flex-wrap: wrap;
  flex: 1 1 auto;
  align-items: center;
  min-width: 0;
  gap: 8px;
  color: var(--el-text-color-secondary);
}

.form-tip :deep(.el-switch) {
  flex-shrink: 0;
}

.reference-status {
  font-size: 13px;
  line-height: 1.5;
}

.reference-status.is-warning {
  color: var(--el-color-warning);
}

.reference-help {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--el-border-radius-small);
  background: transparent;
  color: inherit;
  cursor: help;
}

.reference-help:hover {
  color: var(--el-text-color-primary);
  background: var(--el-fill-color-light);
}

.reference-help:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}

.reference-help .el-icon {
  font-size: 16px;
}

.form-actions {
  display: flex;
  flex-shrink: 0;
  margin-left: auto;
  justify-content: flex-end;
  gap: 12px;
}

/* 下拉菜单挂载到页面，越过面板滚动边界。 */
:deep(.el-select__popper),
:global(.el-popper.optimize-model-popper),
:global(.el-popper.optimize-language-popper) {
  z-index: calc(var(--z-index-popover) + 2) !important;
  background-color: var(--card-bg) !important;
  border: 1px solid var(--border-color) !important;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.24) !important;
  backdrop-filter: none !important;
}
</style>
