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
import { ref, computed, watch } from "vue";
import {
  DEFAULT_MODEL_IDENTITY_PRESETS,
  getModelIdentity,
  materializeModelIdentity,
  normalizeCanonicalModelId,
} from "@aiohub/llm-core";
import { customMessage } from "@/utils/customMessage";
import { InfoFilled, MagicStick } from "@element-plus/icons-vue";
import type { LlmModelInfo } from "@/types/llm-profiles";
import { thinkingOutputLimit } from "@/shared/chat/parameter-config";
import type { LlmOperation } from "@aiohub/llm-core";
import ModelRoutingEditor from "./ModelRoutingEditor.vue";
import { PRESET_ICONS } from "@/config/preset-icons";
import { MODEL_CAPABILITIES } from "@/config/model-capabilities";
import { useModelMetadata } from "@/composables/useModelMetadata";
import { detachModifiedMetadataPaths } from "@/utils/modelMetadataMaterialization";
import IconPresetSelector from "@/components/common/IconPresetSelector.vue";
import RichCodeEditor from "@/components/common/RichCodeEditor.vue";
import { createModuleLogger } from "@/utils/logger";
import PostProcessingPanel from "@/tools/agent-manager/components/parameters/PostProcessingPanel.vue";
import MediaGenParamsEditor from "@/views/Settings/model-metadata/components/MediaGenParamsEditor.vue";
import type { ContextPostProcessRule } from "@/shared/chat/llm";
import type { MediaGenParamRules } from "@/types/model-metadata";

const logger = createModuleLogger("ModelEditDialog");
const { materializeModel } = useModelMetadata();

const props = defineProps<{
  visible: boolean;
  model: LlmModelInfo | null;
  isEditing: boolean; // true 表示编辑现有模型，false 表示新增
  providerType?: string;
  profileOptions?: import("@aiohub/llm-core").LlmExecutionProfile["options"];
  saveModel?: (model: LlmModelInfo) => Promise<void>;
}>();

const emit = defineEmits<{
  (e: "update:visible", value: boolean): void;
  (e: "save", model: LlmModelInfo): void;
}>();

// 根据 MODEL_CAPABILITIES 动态生成一个所有功能都为 false 的对象
const createDefaultCapabilities = () => {
  const capabilities: Record<string, boolean> = {};
  for (const cap of MODEL_CAPABILITIES) {
    capabilities[cap.key] = false;
  }
  return capabilities as Required<LlmModelInfo>["capabilities"];
};

// 内部表单状态
const modelEditForm = ref<LlmModelInfo>({
  id: "",
  name: "",
  group: "",
  capabilities: createDefaultCapabilities(),
  tokenLimits: {},
  pricing: {},
});

const showPresetIconDialog = ref(false);
const jsonError = ref<string | null>(null);
const metadataManagedBaseline = ref<LlmModelInfo | null>(null);
const modelIdentityCanonicalId = ref("");
const modelIdentityRevision = ref("");
const expandedAdvancedSections = ref<string[]>([]);

watch(
  () => props.visible,
  () => {
    expandedAdvancedSections.value = [];
  }
);

const identityOptions = Array.from(
  new Set(
    DEFAULT_MODEL_IDENTITY_PRESETS.map((preset) => preset.identity.canonicalId)
  )
).sort();

const isEmbeddingModel = computed(
  () => modelEditForm.value.capabilities?.embedding === true
);

const identitySourceLabel = computed(() => {
  if (!modelIdentityCanonicalId.value.trim()) return "未识别";
  const current = getModelIdentity(modelEditForm.value);
  if (
    current &&
    current.canonicalId ===
      normalizeCanonicalModelId(modelIdentityCanonicalId.value) &&
    (current.revision ?? "") === modelIdentityRevision.value.trim()
  ) {
    return {
      builtin: "自动识别",
      provider: "服务商提供",
      user: "手动设置",
    }[current.source];
  }
  return "手动设置";
});

const normalizeIdentityInput = () => {
  const normalized = normalizeCanonicalModelId(modelIdentityCanonicalId.value);
  if (normalized) modelIdentityCanonicalId.value = normalized;
};

// 监听外部模型变化，更新内部表单
watch(
  () => props.model,
  (newModel) => {
    expandedAdvancedSections.value = [];
    if (newModel) {
      // 处理 defaultPostProcessingRules 的兼容性
      let defaultRules: ContextPostProcessRule[] = [];
      if (newModel.defaultPostProcessingRules) {
        if (
          newModel.defaultPostProcessingRules.length > 0 &&
          typeof newModel.defaultPostProcessingRules[0] === "string"
        ) {
          // 旧数据格式 (string[]) -> 新格式 (ContextPostProcessRule[])
          defaultRules = (
            newModel.defaultPostProcessingRules as unknown as string[]
          ).map((id) => ({
            type: id,
            enabled: true,
          }));
        } else {
          // 新数据格式
          defaultRules =
            newModel.defaultPostProcessingRules as ContextPostProcessRule[];
        }
      }

      modelEditForm.value = {
        ...newModel,
        capabilities: {
          ...createDefaultCapabilities(),
          reasoningEffortOptions: [],
          ...newModel.capabilities,
        },
        tokenLimits: newModel.tokenLimits || {},
        pricing: newModel.pricing || {},
        customParameters: newModel.customParameters || {},
        defaultPostProcessingRules: defaultRules,
      };
      metadataManagedBaseline.value = JSON.parse(
        JSON.stringify(modelEditForm.value)
      );
      const identity = getModelIdentity(newModel);
      modelIdentityCanonicalId.value = identity?.canonicalId ?? "";
      modelIdentityRevision.value = identity?.revision ?? "";
    } else {
      // 新增模式，重置表单
      modelEditForm.value = {
        id: "",
        name: "",
        group: "",
        capabilities: {
          ...createDefaultCapabilities(),
          reasoningEffortOptions: [],
        },
        tokenLimits: {},
        pricing: {},
        customParameters: {},
      };
      modelIdentityCanonicalId.value = "";
      modelIdentityRevision.value = "";
      metadataManagedBaseline.value = null;
    }
  },
  { immediate: true }
);

// 保存模型
const isSaving = ref(false);
const defaultThinkingSelection = computed({
  get: () => {
    const value = modelEditForm.value.defaultThinking;
    if (!value) return "";
    if (modelEditForm.value.capabilities?.thinkingConfigType === "effort")
      return value.reasoningEffort ?? "";
    return value.thinkingEnabled === undefined
      ? ""
      : value.thinkingEnabled
        ? "on"
        : "off";
  },
  set: (value: string) => {
    if (!value) {
      delete modelEditForm.value.defaultThinking;
      return;
    }
    const type = modelEditForm.value.capabilities?.thinkingConfigType;
    modelEditForm.value.defaultThinking =
      type === "effort"
        ? { reasoningEffort: value }
        : {
            thinkingEnabled: value === "on",
            ...(type === "budget" &&
              value === "on" && {
                thinkingBudget:
                  modelEditForm.value.defaultThinking?.thinkingBudget ?? 8192,
              }),
          };
  },
});
const defaultThinkingBudget = computed({
  get: () => modelEditForm.value.defaultThinking?.thinkingBudget ?? 8192,
  set: (value: number | undefined) => {
    modelEditForm.value.defaultThinking = {
      thinkingEnabled: true,
      thinkingBudget: value ?? 8192,
    };
  },
});
const handleSave = async () => {
  if (isSaving.value) return;
  if (!modelEditForm.value.id.trim()) {
    customMessage.error("请输入模型 ID");
    return;
  }
  if (!modelEditForm.value.name.trim()) {
    customMessage.error("请输入模型名称");
    return;
  }

  const modelToSave = detachModifiedMetadataPaths(
    metadataManagedBaseline.value ?? props.model ?? undefined,
    JSON.parse(JSON.stringify(modelEditForm.value))
  );
  delete modelToSave.modelIdentitySuggestion;
  const identityInput = modelIdentityCanonicalId.value.trim();
  if (identityInput) {
    const canonicalId = normalizeCanonicalModelId(identityInput);
    if (!canonicalId) {
      customMessage.error(
        "统一标识请按“开发商/模型名”填写，例如 google/gemini-embedding-2；支持字母、数字、点、下划线和连字符"
      );
      return;
    }
    const revision = modelIdentityRevision.value.trim();
    const previous = props.model ? getModelIdentity(props.model) : null;
    const unchanged =
      previous?.canonicalId === canonicalId &&
      (previous.revision ?? "") === revision;
    modelToSave.modelIdentity = unchanged
      ? previous
      : {
          canonicalId,
          ...(revision ? { revision } : {}),
          source: "user",
        };
  } else {
    delete modelToSave.modelIdentity;
  }
  if (!modelToSave.provider && props.providerType) {
    modelToSave.provider = props.providerType;
  }
  if (!hasMediaGenParams(modelToSave.mediaGenParams)) {
    delete modelToSave.mediaGenParams;
  }

  isSaving.value = true;
  try {
    if (props.saveModel) await props.saveModel(modelToSave);
    else emit("save", modelToSave);
    handleClose();
  } catch (error) {
    customMessage.error(
      error instanceof Error ? error.message : "保存模型配置失败"
    );
  } finally {
    isSaving.value = false;
  }
};

// 关闭对话框
const handleClose = () => {
  emit("update:visible", false);
};

// 选择预设图标
const selectPresetIcon = (icon: any) => {
  const iconPath = icon.path;
  modelEditForm.value.icon = iconPath;
  showPresetIconDialog.value = false;
};

// 打开模型图标选择器
const openModelIconSelector = () => {
  showPresetIconDialog.value = true;
};

// 应用预设配置
// 格式化模型名称
const formatModelName = (modelId: string): string => {
  // 找到最后一个 / 的位置
  const lastSlashIndex = modelId.lastIndexOf("/");

  // 如果找到 /，取后面的部分，否则使用整个 ID
  let name =
    lastSlashIndex !== -1 ? modelId.substring(lastSlashIndex + 1) : modelId;

  // 将 - 替换为空格
  name = name.replace(/-/g, " ");

  // 将 gpt 替换为 GPT
  name = name.replace(/\bgpt\b/gi, "GPT");

  // 首字母大写
  if (name.length > 0) {
    name = name.charAt(0).toUpperCase() + name.slice(1);
  }

  return name;
};

// 应用预设配置
const applyPreset = () => {
  const modelId = modelEditForm.value.id.trim();
  if (!modelId) {
    customMessage.warning("请先输入模型 ID");
    return;
  }
  const before = JSON.stringify(modelEditForm.value);
  const materialized = materializeModel({
    ...modelEditForm.value,
    provider: modelEditForm.value.provider || props.providerType,
  }).model;
  const identified = getModelIdentity(materialized)
    ? materialized
    : materializeModelIdentity(materialized);
  modelEditForm.value = {
    ...identified,
    name: identified.name || formatModelName(modelId),
  };
  metadataManagedBaseline.value = JSON.parse(
    JSON.stringify(modelEditForm.value)
  );
  const identity = getModelIdentity(modelEditForm.value);
  if (identity) {
    modelIdentityCanonicalId.value = identity.canonicalId;
    modelIdentityRevision.value = identity.revision ?? "";
  }
  const changed = JSON.stringify(modelEditForm.value) !== before;
  customMessage[changed ? "success" : "info"](
    changed ? "已应用模型预设" : "所有字段已有值，未覆盖"
  );
};
const dialogTitle = computed(() => {
  return props.isEditing ? "编辑模型" : "添加模型";
});

// Token 预设值
const contextLengthPresets = [
  { label: "1K", value: 1024 },
  { label: "2K", value: 2048 },
  { label: "4K", value: 4096 },
  { label: "8K", value: 8192 },
  { label: "16K", value: 16384 },
  { label: "32K", value: 32768 },
  { label: "64K", value: 64000 },
  { label: "128K", value: 128000 },
  { label: "200K", value: 200000 },
  { label: "256K", value: 262144 },
  { label: "500K", value: 500000 },
  { label: "1M", value: 1000000 },
  { label: "2M", value: 2000000 },
  { label: "4M", value: 4000000 },
  { label: "10M", value: 10000000 },
  { label: "20M", value: 20000000 },
  { label: "50M", value: 50000000 },
];

const outputLimitPresets = [
  { label: "2K", value: 2048 },
  { label: "4K", value: 4096 },
  { label: "8K", value: 8192 },
  { label: "16K", value: 16384 },
  { label: "32K", value: 32768 },
  { label: "64K", value: 65536 },
  { label: "128K", value: 131072 },
  { label: "256K", value: 262144 },
];

// 应用预设值
const applyContextPreset = (value: number) => {
  if (!modelEditForm.value.tokenLimits) {
    modelEditForm.value.tokenLimits = {};
  }
  modelEditForm.value.tokenLimits.contextLength = value;
};

const applyOutputPreset = (value: number) => {
  if (!modelEditForm.value.tokenLimits) {
    modelEditForm.value.tokenLimits = {};
  }
  modelEditForm.value.tokenLimits.output = value;
};

const ensureModelCapabilities = () => {
  if (!modelEditForm.value.capabilities) {
    modelEditForm.value.capabilities = {
      ...createDefaultCapabilities(),
      reasoningEffortOptions: [],
    };
  }
  return modelEditForm.value.capabilities;
};

const maxImageDimension = computed<number | null>({
  get: () => modelEditForm.value.capabilities?.maxImageDimension ?? null,
  set: (value) => {
    const capabilities = ensureModelCapabilities();
    if (value === null || value === undefined) {
      delete capabilities.maxImageDimension;
      return;
    }
    capabilities.maxImageDimension = value;
  },
});

const showMediaGenParamsEditor = computed(() => {
  const capabilities = modelEditForm.value.capabilities;
  return (
    capabilities?.imageGeneration === true ||
    capabilities?.videoGeneration === true ||
    capabilities?.audioGeneration === true ||
    capabilities?.musicGeneration === true
  );
});

function hasMediaGenParams(
  params: MediaGenParamRules | undefined
): params is MediaGenParamRules {
  return !!params && Object.keys(params).length > 0;
}

// 模型声明的能力对应可编辑的路由操作。专用决策模型不显示对话路由。
const routingOperations = computed<LlmOperation[]>(() => {
  const capabilities = modelEditForm.value.capabilities;
  const operations: LlmOperation[] = capabilities?.decision ? [] : ["chat"];
  if (capabilities?.decision) operations.push("decision");
  if (capabilities?.embedding) operations.push("embedding");
  if (capabilities?.rerank) operations.push("rerank");
  if (capabilities?.asr) operations.push("transcription");
  if (capabilities?.imageGeneration) operations.push("image");
  if (capabilities?.audioGeneration) operations.push("audio");
  if (capabilities?.videoGeneration) operations.push("video");
  if (capabilities?.musicGeneration) operations.push("music");
  return operations;
});

// 自定义参数的 JSON 字符串计算属性
const customParametersJsonString = computed({
  get: () => {
    if (
      !modelEditForm.value.customParameters ||
      Object.keys(modelEditForm.value.customParameters).length === 0
    ) {
      return "";
    }
    try {
      return JSON.stringify(modelEditForm.value.customParameters, null, 2);
    } catch (e) {
      logger.error("Failed to stringify custom parameters", e);
      return "{}"; // 返回一个空对象字符串作为回退
    }
  },
  set: (value) => {
    if (!value.trim()) {
      modelEditForm.value.customParameters = {};
      jsonError.value = null;
      return;
    }
    try {
      modelEditForm.value.customParameters = JSON.parse(value);
      jsonError.value = null;
    } catch (e) {
      // 解析失败时，设置错误提示，并且不更新数据
      jsonError.value = "JSON 格式无效，请检查语法。";
      logger.warn("Invalid JSON for custom parameters", e);
    }
  },
});
</script>

<template>
  <BaseDialog
    :model-value="visible"
    @update:model-value="handleClose"
    :title="dialogTitle"
    width="75%"
    height="75vh"
  >
    <template #content>
      <div class="form-container">
        <el-form :model="modelEditForm" label-width="110px">
          <!-- 基本信息 -->
          <el-divider content-position="left">基本信息</el-divider>

          <el-form-item label="模型 ID">
            <el-input v-model="modelEditForm.id" placeholder="例如: gpt-4o">
              <template #append>
                <el-button
                  :icon="MagicStick"
                  @click="applyPreset"
                  title="根据模型 ID 自动应用预设配置"
                >
                  应用预设
                </el-button>
              </template>
            </el-input>
            <div class="form-hint">
              输入模型 ID 后可点击"应用预设"自动填充名称、分组、图标、描述和能力
            </div>
          </el-form-item>

          <el-form-item label="显示名称">
            <el-input v-model="modelEditForm.name" placeholder="例如: GPT-4o" />
          </el-form-item>

          <el-form-item label="分组">
            <el-input
              v-model="modelEditForm.group"
              placeholder="可选，例如: GPT-4 系列"
            />
          </el-form-item>

          <el-form-item label="描述">
            <el-input
              v-model="modelEditForm.description"
              type="textarea"
              :rows="2"
              placeholder="可选，模型描述信息"
            />
          </el-form-item>

          <el-form-item label="模型图标">
            <el-input
              v-model="modelEditForm.icon"
              placeholder="可选，自定义图标路径或选择预设"
            >
              <template #append>
                <el-button @click="openModelIconSelector">选择预设</el-button>
              </template>
            </el-input>
            <div class="form-hint">留空则使用全局规则自动匹配</div>
          </el-form-item>

          <!-- Token 限制 -->
          <el-divider content-position="left">Token 限制</el-divider>

          <el-form-item label="上下文窗口">
            <div class="token-input-group">
              <el-select
                :model-value="modelEditForm.tokenLimits?.contextLength"
                @update:model-value="applyContextPreset"
                placeholder="选择预设"
                clearable
                class="preset-selector"
              >
                <el-option
                  v-for="preset in contextLengthPresets"
                  :key="preset.value"
                  :label="preset.label"
                  :value="preset.value"
                />
              </el-select>
              <el-input-number
                v-model="modelEditForm.tokenLimits!.contextLength"
                :min="0"
                :max="10000000"
                :step="1000"
                controls-position="right"
                class="token-input"
              />
            </div>
            <div class="form-hint">
              模型可处理的总 token 数量（包含输入和历史消息）
            </div>
          </el-form-item>

          <el-form-item label="输出限制">
            <div class="token-input-group">
              <el-select
                :model-value="modelEditForm.tokenLimits?.output"
                @update:model-value="applyOutputPreset"
                placeholder="选择预设"
                clearable
                class="preset-selector"
              >
                <el-option
                  v-for="preset in outputLimitPresets"
                  :key="preset.value"
                  :label="preset.label"
                  :value="preset.value"
                />
              </el-select>
              <el-input-number
                v-model="modelEditForm.tokenLimits!.output"
                :min="0"
                :max="1000000"
                :step="1000"
                controls-position="right"
                class="token-input"
              />
            </div>
            <div class="form-hint">
              单次响应最大输出 token 数（包含推理 token）
            </div>
          </el-form-item>

          <!-- 模型能力 -->
          <el-divider content-position="left">模型能力</el-divider>

          <div class="capabilities-grid">
            <div
              v-for="capability in MODEL_CAPABILITIES"
              :key="capability.key"
              class="capability-item"
            >
              <el-switch
                v-model="modelEditForm.capabilities![capability.key]"
                size="small"
              />
              <el-icon
                v-if="capability.icon"
                class="capability-icon"
                :style="{ color: capability.color }"
              >
                <component :is="capability.icon" />
              </el-icon>
              <span class="capability-label">{{ capability.label }}</span>
              <el-tooltip
                :content="capability.description"
                placement="top"
                effect="dark"
              >
                <el-icon class="capability-info">
                  <InfoFilled />
                </el-icon>
              </el-tooltip>
            </div>
          </div>

          <el-collapse
            v-model="expandedAdvancedSections"
            class="model-advanced-collapse"
          >
            <el-collapse-item v-if="isEmbeddingModel" name="identity">
              <template #title>
                <div class="advanced-section-heading">
                  <span class="advanced-section-title">模型身份</span>
                  <span class="advanced-section-hint"
                    >识别不同渠道中的同一模型</span
                  >
                </div>
              </template>
              <p class="advanced-section-description">
                统一标识说明是哪款模型，固定版本说明是它的哪一版。知识库会参考这两项，判断已有向量能否继续使用。通常保留自动识别的结果即可。
              </p>
              <el-form-item label="统一标识">
                <div class="identity-editor">
                  <el-select
                    v-model="modelIdentityCanonicalId"
                    filterable
                    allow-create
                    clearable
                    default-first-option
                    placeholder="选择或填写，例如 google/gemini-embedding-2"
                    @blur="normalizeIdentityInput"
                  >
                    <el-option
                      v-for="identity in identityOptions"
                      :key="identity"
                      :label="identity"
                      :value="identity"
                    />
                  </el-select>
                  <span class="identity-source">{{ identitySourceLabel }}</span>
                </div>
                <div class="form-hint">
                  按“开发商/模型名”填写。同一款模型在不同渠道中应使用相同标识，例如
                  google/gemini-embedding-2。
                </div>
              </el-form-item>

              <el-form-item label="固定版本">
                <el-input
                  v-model="modelIdentityRevision"
                  clearable
                  placeholder="可选，填写服务商明确提供的版本号"
                />
                <div class="form-hint">
                  用于区分同一模型的不同版本。服务商提供了固定版本号时照填，其余情况留空。
                </div>
              </el-form-item>
            </el-collapse-item>

            <el-collapse-item name="routing">
              <template #title>
                <div class="advanced-section-heading">
                  <span class="advanced-section-title">模型路由</span>
                  <span class="advanced-section-hint">请求协议与接口地址</span>
                </div>
              </template>
              <p class="advanced-section-description">
                聚合渠道按模型协议偏好选择服务商支持的接口。需要固定协议或专用地址时，在这里单独设置。
              </p>
              <el-form-item label="请求协议">
                <ModelRoutingEditor
                  v-model="modelEditForm.routing"
                  :operations="routingOperations"
                  :provider-type="providerType"
                  :profile-options="profileOptions"
                />
              </el-form-item>
            </el-collapse-item>
          </el-collapse>

          <!-- 图片输入限制 -->
          <el-divider content-position="left">图片输入限制</el-divider>

          <el-form-item label="最大输入尺寸">
            <div class="token-input-group">
              <el-select
                v-model="maxImageDimension"
                placeholder="选择预设"
                clearable
                class="preset-selector"
              >
                <el-option label="1024" :value="1024" />
                <el-option label="2048（Qwen/OpenAI）" :value="2048" />
                <el-option label="4096" :value="4096" />
                <el-option label="8192（Gemini）" :value="8192" />
                <el-option label="不限制" :value="0" />
              </el-select>
              <el-input-number
                v-model="maxImageDimension"
                :min="0"
                :max="32768"
                :step="128"
                controls-position="right"
                class="token-input"
              />
            </div>
            <div class="form-hint">
              图片输入的最大像素尺寸（宽或高），超出将自动等比缩放。 0
              或清空即不限制。常见值：Qwen/OpenAI=2048，Claude=8000，Gemini=8192
            </div>
          </el-form-item>

          <!-- 思考能力配置 -->
          <el-divider content-position="left">思考能力配置</el-divider>

          <el-form-item label="配置模式">
            <div style="width: 100%">
              <el-radio-group
                v-model="modelEditForm.capabilities!.thinkingConfigType"
              >
                <el-radio value="none">无</el-radio>
                <el-radio value="switch">开关模式</el-radio>
                <el-radio value="budget">预算模式</el-radio>
                <el-radio value="effort">等级模式</el-radio>
              </el-radio-group>
              <div class="form-hint">
                决定了在 Agent 参数面板中如何配置该模型的思考/推理能力。
              </div>
            </div>
          </el-form-item>

          <el-form-item
            v-if="modelEditForm.capabilities?.thinkingConfigType === 'effort'"
            label="可用等级"
          >
            <el-select
              v-model="modelEditForm.capabilities!.reasoningEffortOptions"
              multiple
              filterable
              allow-create
              default-first-option
              :reserve-keyword="false"
              placeholder="选择或输入等级，回车添加"
              style="width: 100%"
            >
              <el-option label="low" value="low" />
              <el-option label="medium" value="medium" />
              <el-option label="high" value="high" />
              <el-option label="max" value="max" />
            </el-select>
            <div class="form-hint">
              当配置模式为“等级模式”时，在此处定义可用的等级选项。支持手动输入自定义等级。
            </div>
          </el-form-item>

          <!-- 默认后处理规则 -->
          <el-form-item
            v-if="
              modelEditForm.capabilities?.thinking &&
              modelEditForm.capabilities.thinkingConfigType &&
              modelEditForm.capabilities.thinkingConfigType !== 'none'
            "
            label="默认思考状态"
          >
            <div style="width: 100%">
              <el-select
                v-model="defaultThinkingSelection"
                style="width: 100%"
                aria-label="默认思考状态"
              >
                <el-option label="未设置（服务端决定）" value="" />
                <template
                  v-if="
                    modelEditForm.capabilities.thinkingConfigType === 'effort'
                  "
                >
                  <el-option
                    v-for="effort in modelEditForm.capabilities
                      .reasoningEffortOptions"
                    :key="effort"
                    :label="effort"
                    :value="effort"
                  />
                </template>
                <template v-else>
                  <el-option label="默认开启" value="on" />
                  <el-option label="默认关闭" value="off" />
                </template>
              </el-select>
              <el-input-number
                v-if="
                  modelEditForm.capabilities.thinkingConfigType === 'budget' &&
                  defaultThinkingSelection === 'on'
                "
                v-model="defaultThinkingBudget"
                :min="1024"
                :max="Math.max(1024, thinkingOutputLimit(modelEditForm) - 1024)"
                :step="1024"
                aria-label="默认思考预算"
                style="margin-top: 8px"
              />
              <div class="form-hint">
                输入区选择“默认”时使用此设置；未设置时由服务端决定。
              </div>
            </div>
          </el-form-item>

          <el-divider content-position="left">默认配置</el-divider>

          <el-form-item label="默认后处理规则">
            <template #label>
              <div style="display: flex; align-items: center">
                <span>后处理规则</span>
                <el-tooltip
                  content="此配置仅适用于 LLM Chat 工具，不会影响其他功能。"
                  placement="top"
                >
                  <el-icon
                    style="margin-left: 4px; color: var(--el-color-info)"
                  >
                    <InfoFilled />
                  </el-icon>
                </el-tooltip>
              </div>
            </template>
            <PostProcessingPanel
              v-model="modelEditForm.defaultPostProcessingRules"
            />
            <div class="form-hint">
              Chat
              工具专属配置。这些规则会作为默认值，与智能体的具体配置合并使用。
            </div>
          </el-form-item>

          <!-- 自定义参数 -->
          <template v-if="showMediaGenParamsEditor">
            <el-divider content-position="left">媒体生成参数规则</el-divider>
            <el-form-item label="参数规则">
              <div class="media-params-editor-wrapper">
                <MediaGenParamsEditor v-model="modelEditForm.mediaGenParams" />
              </div>
              <div class="form-hint">
                此规则只影响媒体生成工具的参数面板与请求清洁。留空时使用全局模型元数据规则。
              </div>
            </el-form-item>
          </template>

          <el-divider content-position="left">自定义参数</el-divider>
          <el-form-item label="模型专属参数" :error="jsonError">
            <div class="code-editor-wrapper">
              <RichCodeEditor
                v-model="customParametersJsonString"
                language="json"
                :line-numbers="true"
                :word-wrap="true"
                style="height: 220px"
              />
            </div>
            <div class="form-hint">
              为该模型指定非标准的、专属的 API
              参数。请输入合法的JSON格式。这些参数将与标准请求参数合并。
            </div>
          </el-form-item>

          <!-- 价格信息 -->
          <el-divider content-position="left">价格配置</el-divider>

          <el-form-item label="输入价格">
            <el-input
              v-model="modelEditForm.pricing!.prompt"
              placeholder="例如: $0.01 / 1M tokens"
            >
              <template #prepend>$</template>
            </el-input>
            <div class="form-hint">每百万 token 的输入价格</div>
          </el-form-item>

          <el-form-item label="输出价格">
            <el-input
              v-model="modelEditForm.pricing!.completion"
              placeholder="例如: $0.03 / 1M tokens"
            >
              <template #prepend>$</template>
            </el-input>
            <div class="form-hint">每百万 token 的输出价格</div>
          </el-form-item>

          <el-form-item label="请求价格">
            <el-input
              v-model="modelEditForm.pricing!.request"
              placeholder="例如: $0.001 / request"
            >
              <template #prepend>$</template>
            </el-input>
            <div class="form-hint">每次请求的固定价格（可选）</div>
          </el-form-item>

          <el-form-item label="图像价格">
            <el-input
              v-model="modelEditForm.pricing!.image"
              placeholder="例如: $0.005 / image"
            >
              <template #prepend>$</template>
            </el-input>
            <div class="form-hint">每张图像的处理价格（可选）</div>
          </el-form-item>
        </el-form>
      </div>

      <!-- 预设图标选择对话框 -->
      <BaseDialog
        v-model="showPresetIconDialog"
        title="选择预设图标"
        width="80%"
      >
        <template #content>
          <IconPresetSelector
            :icons="PRESET_ICONS"
            :get-icon-path="(path: string) => path"
            show-search
            show-categories
            @select="selectPresetIcon"
          />
        </template>
      </BaseDialog>
    </template>

    <template #footer>
      <el-button @click="handleClose">取消</el-button>
      <el-button type="primary" :loading="isSaving" @click="handleSave"
        >确定</el-button
      >
    </template>
  </BaseDialog>
</template>

<style scoped>
/* 表单滚动容器 */
.form-container {
  padding: 20px 20px 10px;
}

/* 表单提示 */
.form-hint {
  font-size: 12px;
  color: var(--text-color-secondary);
  margin-top: 8px;
}

.identity-editor {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 12px;
  align-items: center;
  width: 100%;
}

.identity-source {
  min-width: 64px;
  color: var(--text-color-secondary);
  font-size: 12px;
  text-align: right;
}

.model-advanced-collapse {
  margin: 24px 0;
  --el-collapse-border-color: var(--border-color);
  --el-collapse-header-height: 48px;
  --el-collapse-header-bg-color: transparent;
  --el-collapse-content-bg-color: transparent;
  --el-collapse-header-text-color: var(--text-color);
  --el-collapse-content-text-color: var(--text-color);
}

.advanced-section-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 16px;
  padding: 10px 0;
  line-height: 1.5;
  text-align: left;
}

.advanced-section-title {
  font-size: 14px;
  font-weight: 500;
}

.advanced-section-hint,
.advanced-section-description {
  font-size: 12px;
  color: var(--text-color-secondary);
}

.advanced-section-description {
  margin: 0 0 16px;
  line-height: 1.7;
}

.model-advanced-collapse :deep(.el-collapse-item__content) {
  padding: 8px 0 0;
}

/* Token 输入组合 */
.token-input-group {
  display: flex;
  gap: 12px;
  width: 100%;
}

.preset-selector {
  width: 140px;
  flex-shrink: 0;
}

.token-input {
  flex: 1;
  min-width: 0;
}

.token-input :deep(.el-input-number__decrease),
.token-input :deep(.el-input-number__increase) {
  width: 32px;
}

/* 能力开关网格布局 */
.capabilities-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 16px 12px;
  padding: 8px 0 0 28px;
}

.capability-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--el-fill-color-lighter);
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
}

.capability-item:hover {
  background: var(--el-fill-color-light);
}

.capability-icon {
  margin: 0 2px 0 4px;
  font-size: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.capability-label {
  font-size: 13px;
  color: var(--text-color);
  flex: 1;
  user-select: none;
  cursor: default;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.capability-info {
  font-size: 14px;
  color: var(--el-color-info);
  cursor: help;
  opacity: 0.6;
  transition: opacity 0.2s;
}

.capability-info:hover {
  opacity: 1;
  color: var(--el-color-primary);
}

.code-editor-wrapper {
  width: 100%;
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
  overflow: hidden;
}

.media-params-editor-wrapper {
  width: 100%;
  padding: 12px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  background: var(--card-bg);
}

pre {
  background-color: var(--el-fill-color-light);
  padding: 8px;
  border-radius: 4px;
  font-family: "Courier New", Courier, monospace;
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-all;
  margin-top: 8px;
}
</style>
