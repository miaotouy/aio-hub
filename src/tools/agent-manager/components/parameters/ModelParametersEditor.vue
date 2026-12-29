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

import { ref, computed, watch, nextTick } from "vue";
import type { LlmParameters } from "@/shared/chat/llm";
import { resolveChatInputBudget } from "@/shared/chat/request-budget";
import type {
  ProviderType,
  LlmParameterSupport,
  LlmModelInfo,
} from "@/types/llm-profiles";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import type { ToolbarUsage } from "@/shared/chat/context-usage-display";
import type { ContextPreviewData } from "@/shared/chat/context";
import ConfigSection from "@/tools/llm-chat/components/common/ConfigSection.vue";
import ParameterItem from "./ParameterItem.vue";
import ContextCompressionConfigPanel from "./ContextCompressionConfigPanel.vue";
import {
  ParameterConfig,
  parameterConfigs,
  buildThinkingBudgetPatch,
} from "@/shared/chat/parameter-config";
import { initLocalParams } from "../../utils/parameterEdits";

import {
  getParameterSettingGroup,
  sidebarParameterKeys,
  isEditorParameterVisible,
  isSafetySettingsVisible,
  type ModelParameterGroup,
  type ParameterEditorPresentation,
} from "./parameterEditorConfig";

// 参数面板
import SafetySettingsPanel from "./SafetySettingsPanel.vue";
import PostProcessingPanel from "./PostProcessingPanel.vue";
import CustomParamsPanel from "./CustomParamsPanel.vue";
import ContextStatsCard from "./ContextStatsCard.vue";
import {
  Setting,
  Tools,
  Document,
  Files,
  Connection,
  MagicStick,
  CirclePlus,
} from "@element-plus/icons-vue";
import { Shield, Image } from "lucide-vue-next";

/**
 * 模型参数编辑器组件
 * 根据渠道类型和模型能力智能显示可用的参数
 */

interface Props {
  modelValue: LlmParameters;
  providerType?: ProviderType;
  modelId?: string;
  capabilities?: LlmModelInfo["capabilities"];
  /** 模型的 Token 限制信息 */
  tokenLimits?: LlmModelInfo["tokenLimits"];
  supportedFeatures?: LlmModelInfo["supportedFeatures"];
  compact?: boolean;
  groups?: readonly ModelParameterGroup[];
  presentation?: ParameterEditorPresentation;
  /** 模型的上下文窗口限制（如果为 undefined 则使用默认最大值） */
  contextLengthLimit?: number;
  /** 由聊天入口传入的上下文统计数据 */
  requestUsage?: ToolbarUsage;
  usageDisplay?: { window?: number; simple: boolean };
  externalStats?: ContextPreviewData["statistics"] | null;
  externalStatsError?: string | null;
  externalStatsLoading?: boolean;
  compactionStatus?: string;
}

const props = withDefaults(defineProps<Props>(), {
  compact: false,
  externalStats: null,
  presentation: "sidebar",
});

const emit = defineEmits<{
  (e: "update:modelValue", value: LlmParameters, previous: LlmParameters): void;
  (e: "retry-context-stats"): void;
  (e: "open-tool-settings"): void;
  (
    e: "open-settings",
    location: { sectionId: "model.generation" | "model.context" }
  ): void;
}>();

const { getSupportedParameters } = useLlmProfiles();

// 获取支持的参数
const supportedParameters = computed<LlmParameterSupport>(() => {
  if (!props.providerType) {
    return {
      temperature: true,
      maxTokens: true,
    };
  }
  return getSupportedParameters(props.providerType);
});

// 本地状态
const localParams = ref<LlmParameters>(initLocalParams(props.modelValue));

const modelContextLimit = computed(() => {
  const limit = props.tokenLimits?.contextLength ?? props.contextLengthLimit;
  return limit && limit > 0 ? limit : undefined;
});
const inputBudget = computed(() =>
  resolveChatInputBudget(
    modelContextLimit.value,
    localParams.value.contextManagement?.maxContextTokens
  )
);
const customContextLimit = ref<number>();
const contextLimitPresets = [
  { label: "32K", value: 32768 },
  { label: "64K", value: 65536 },
  { label: "128K", value: 131072 },
  { label: "256K", value: 262144 },
  { label: "512K", value: 524288 },
  { label: "1M", value: 1000000 },
];
const contextLimitMode = computed({
  get: () =>
    (localParams.value.contextManagement?.maxContextTokens ?? 0) > 0
      ? "custom"
      : "model",
  set: (mode: string) => {
    const current = localParams.value.contextManagement?.maxContextTokens;
    if (current && current > 0) customContextLimit.value = current;
    updateContextLimit(
      mode === "model" ? 0 : (customContextLimit.value ?? inputBudget.value)
    );
  },
});
function updateContextLimit(value: number | undefined) {
  updateParameter("contextManagement", {
    ...localParams.value.contextManagement,
    enabled: localParams.value.contextManagement?.enabled !== false,
    retainedCharacters: localParams.value.contextManagement?.retainedCharacters,
    maxContextTokens: value ?? 0,
  });
}
function updateCustomContextLimit(value: string | number) {
  const tokens = Number(value);
  if (Number.isSafeInteger(tokens) && tokens > 0) {
    updateContextLimit(tokens);
  }
}

// 监听外部值变化
watch(
  () => props.modelValue,
  (newVal) => {
    // 使用相同的初始化逻辑，确保外部更新也能正确处理启用状态
    localParams.value = initLocalParams(newVal);
  },
  { deep: true }
);

// 在同一次编辑中完成预算联动，再向父组件提交，避免双向 watcher 覆盖输入。
const updateParameter = <K extends keyof LlmParameters>(
  key: K,
  value: LlmParameters[K]
) => {
  const nextParams = { ...localParams.value, [key]: value };
  // 侧栏的三态开关一次写入显式选择和启用状态，回到默认时只移除启用标记。
  if (
    sidebar &&
    (key === "thinkingEnabled" || key === "webSearchEnabled") &&
    !isParameterEnabled(key)
  ) {
    nextParams.enabledParameters = [
      ...(nextParams.enabledParameters ?? []),
      key,
    ];
  }
  const changedOutput =
    key === "maxCompletionTokens"
      ? nextParams.maxCompletionTokens
      : nextParams.maxTokens;
  if (
    nextParams.thinkingEnabled &&
    props.capabilities?.thinkingConfigType === "budget"
  ) {
    if (key === "thinkingBudget" || key === "thinkingEnabled") {
      const budget =
        nextParams.thinkingBudget || (key === "thinkingEnabled" ? 4096 : 0);
      if (budget) {
        const patch = buildThinkingBudgetPatch({
          parameters: nextParams,
          thinkingBudget: budget,
          maxTokensLimit: maxTokensLimit.value,
          supportedParameters: supportedParameters.value,
        });
        Object.assign(nextParams, patch);
        nextParams.enabledParameters = [
          ...new Set([
            ...(nextParams.enabledParameters ?? []),
            ...Object.keys(patch),
          ]),
        ] as LlmParameters["enabledParameters"];
      }
    } else if (
      (key === "maxTokens" || key === "maxCompletionTokens") &&
      changedOutput &&
      nextParams.thinkingBudget &&
      changedOutput < nextParams.thinkingBudget + 1024
    ) {
      nextParams.thinkingBudget = Math.max(1024, changedOutput - 1024);
    }
  }
  publish(nextParams);
};

function publish(next: LlmParameters) {
  const previous = localParams.value;
  localParams.value = next;
  emit("update:modelValue", next, previous);
}

// 检查参数是否启用
const isParameterEnabled = (key: keyof LlmParameters) => {
  // initLocalParams 保证了 enabledParameters 一定存在
  // 使用类型断言，因为我们知道这里处理的 key 都是标准参数
  return localParams.value.enabledParameters?.includes(key as any) ?? false;
};

// 切换参数启用状态
const toggleParameterEnabled = (key: keyof LlmParameters, enabled: boolean) => {
  const currentEnabled = localParams.value.enabledParameters || [];

  let newEnabled: Array<keyof Omit<LlmParameters, "custom">>;

  if (enabled) {
    // 使用类型断言，因为我们知道这里处理的 key 都是标准参数
    if (!currentEnabled.includes(key as any)) {
      newEnabled = [...currentEnabled, key as any];
    } else {
      newEnabled = currentEnabled as Array<keyof Omit<LlmParameters, "custom">>;
    }
  } else {
    newEnabled = currentEnabled.filter((k) => k !== key) as Array<
      keyof Omit<LlmParameters, "custom">
    >;
  }

  publish({ ...localParams.value, enabledParameters: newEnabled });
};

// 设置页独立管理展开状态，侧边栏沿用持久化的折叠偏好。
const sidebar = props.presentation === "sidebar" ? useLlmChatUiState() : null;
const editorRef = ref<HTMLElement | null>(null);
const expandedGroups = {
  basic: sidebar?.basicParamsExpanded ?? ref(true),
  advanced: ref(true),
  contextManagement: sidebar?.contextManagementExpanded ?? ref(true),
  contextCompression: ref(true),
  contextPostProcessing: ref(true),
  contextCacheOptimization: ref(true),
  imageCompression: ref(true),
  safetySettings: ref(true),
  special: ref(true),
  custom: ref(true),
};
const showGroup = (group: ModelParameterGroup) =>
  sidebar
    ? group === "basic" || group === "contextManagement"
    : !props.groups || props.groups.includes(group);
const revealSetting = async (settingId: string) => {
  const group = getParameterSettingGroup(settingId);
  if (!group || !showGroup(group)) return settingId;
  expandedGroups[group].value = true;
  await nextTick();
  const hasTarget = Array.from(
    editorRef.value?.querySelectorAll<HTMLElement>("[data-setting-id]") || []
  ).some((element) => element.dataset.settingId === settingId);
  return hasTarget ? settingId : `parameters.${group}`;
};
defineExpose({ revealSetting });

// 图片压缩配置的帮助方法
const updateImageCompression = (path: string, value: any) => {
  const current = localParams.value.imageCompression || {
    enabled: false,
    format: "original" as const,
    quality: 0.85,
  };
  const parts = path.split(".");
  const updated = { ...current, [parts[parts.length - 1]]: value };
  updateParameter("imageCompression", updated);
};

// --- 参数配置分组 ---

const basicConfigs = computed(() => {
  if (sidebar) {
    return sidebarParameterKeys(localParams.value, supportedParameters.value)
      .filter(shouldShowParameter)
      .filter(
        (key) =>
          key !== "thinkingBudget" || isParameterEnabled("thinkingEnabled")
      )
      .map((key) =>
        processedConfigs.value.find((config) => config.key === key)!
      );
  }
  return processedConfigs.value.filter(
    (c) => c.group === "basic" && shouldShowParameter(c.key)
  );
});

const advancedConfigs = computed(() =>
  processedConfigs.value.filter(
    (c) => c.group === "advanced" && shouldShowParameter(c.key)
  )
);

const specialConfigs = computed(() =>
  processedConfigs.value.filter(
    (c) => c.group === "special" && shouldShowParameter(c.key)
  )
);

// --- 动态参数处理 ---

// 根据 capabilities 动态处理参数配置，特别是 reasoningEffort 的选项和 maxTokens 的建议值
const processedConfigs = computed(() => {
  const cap = props.capabilities;
  const outputLimit = props.tokenLimits?.output;

  return parameterConfigs.map((config) => {
    // 动态过滤 maxTokens 的建议值，不显示超过模型输出上限的选项
    if (
      (config.key === "maxTokens" || config.key === "maxCompletionTokens") &&
      outputLimit &&
      config.suggestions
    ) {
      return {
        ...config,
        suggestions: config.suggestions.filter((s) => s.value <= outputLimit),
      };
    }

    if (
      config.key === "reasoningEffort" &&
      cap?.thinkingConfigType === "effort"
    ) {
      const options = props.capabilities?.reasoningEffortOptions || [];
      return {
        ...config,
        options: [
          { label: "默认", value: "" },
          ...options.map((opt) => ({ label: opt, value: opt })),
        ],
      };
    }
    return config;
  });
});

const editorContext = computed(() => ({
  parameters: localParams.value,
  supportedParameters: supportedParameters.value,
  providerType: props.providerType,
  modelId: props.modelId,
  capabilities: props.capabilities,
  supportedFeatures: props.supportedFeatures,
}));
const shouldShowParameter = (key: keyof LlmParameters) =>
  isEditorParameterVisible(key, editorContext.value);

// --- 动态覆盖逻辑 ---

// 计算 maxTokens 滑块的最大值
const maxTokensLimit = computed(() =>
  getOutputTokenInputMax(props.tokenLimits?.output)
);

// 覆盖配置对象
const overrides = computed(() => ({
  maxTokens: { max: maxTokensLimit.value },
  maxCompletionTokens: { max: maxTokensLimit.value },
  thinkingBudget: { max: Math.max(1024, maxTokensLimit.value - 1024) },
}));

watch(
  [maxTokensLimit, () => props.modelValue],
  ([limit]) => {
    for (const key of ["maxTokens", "maxCompletionTokens"] as const) {
      const value = localParams.value[key];
      if (value !== undefined && value > limit) updateParameter(key, limit);
    }
  },
  { immediate: true, deep: true }
);

// --- Gemini 安全设置逻辑 ---

const showSafetySettings = computed(() =>
  isSafetySettingsVisible(editorContext.value)
);

// --- 上下文管理参数配置 ---
const retainedCharactersConfig: ParameterConfig = {
  key: "retainedCharacters" as any,
  label: "截断保留字符数",
  type: "slider",
  description:
    "截断消息时保留的开头字符数。0 表示完全删除，推荐 100-200 让消息保留简略开头。",
  group: "basic",
  supportedKey: "maxTokens",
  min: 0,
  max: 500,
  step: 10,
  defaultValue: 100,
};

// --- 上下文统计数据逻辑 ---

const contextStats = computed(() => props.externalStats ?? null);

// 计算是否有开启的后处理规则 (用于 ContextStatsCard 传递)
const hasActivePostProcessingRules = computed(() => {
  const rules = localParams.value.contextPostProcessing?.rules || [];
  return rules.some((r) => r.enabled);
});
</script>

<template>
  <div ref="editorRef" class="model-parameters-editor" :class="{ compact }">
    <!-- 基础参数分组 -->
    <ConfigSection
      v-if="showGroup('basic')"
      data-setting-id="parameters.basic"
      :title="sidebar ? '生成参数' : '基础参数'"
      :action-label="sidebar ? '全部参数' : undefined"
      @action="emit('open-settings', { sectionId: 'model.generation' })"
      :icon="Setting"
      v-model:expanded="expandedGroups.basic.value"
    >
      <ParameterItem
        v-for="config in basicConfigs"
        :compact="!!sidebar"
        :key="config.key"
        :config="config"
        :data-setting-id="`parameters.${config.key}`"
        :model-value="localParams[config.key]"
        :enabled="isParameterEnabled(config.key)"
        @update:model-value="updateParameter(config.key, $event)"
        @update:enabled="toggleParameterEnabled(config.key, $event)"
        :overrides="overrides[config.key as keyof typeof overrides]"
      />
      <div v-if="basicConfigs.length === 0" class="empty-hint">
        此模型没有可配置的基础参数
      </div>
    </ConfigSection>

    <!-- 高级参数分组 -->
    <ConfigSection
      v-if="showGroup('advanced') && advancedConfigs.length > 0"
      data-setting-id="parameters.advanced"
      title="高级参数"
      :icon="Tools"
      v-model:expanded="expandedGroups.advanced.value"
    >
      <ParameterItem
        v-for="config in advancedConfigs"
        :key="config.key"
        :config="config"
        :data-setting-id="`parameters.${config.key}`"
        :model-value="localParams[config.key]"
        :enabled="isParameterEnabled(config.key)"
        @update:model-value="updateParameter(config.key, $event)"
        @update:enabled="toggleParameterEnabled(config.key, $event)"
        :overrides="overrides[config.key as keyof typeof overrides]"
      />
    </ConfigSection>

    <!-- 上下文管理分组 -->
    <ConfigSection
      v-if="showGroup('contextManagement')"
      data-setting-id="parameters.contextManagement"
      :class="{ 'sidebar-context': sidebar }"
      title="上下文管理"
      :action-label="sidebar ? '压缩与处理' : undefined"
      @action="emit('open-settings', { sectionId: 'model.context' })"
      :icon="Document"
      v-model:expanded="expandedGroups.contextManagement.value"
    >
      <!-- 当前上下文统计 -->
      <ContextStatsCard
        :stats="contextStats"
        :request-usage="requestUsage"
        :error="props.externalStatsError"
        :loading="props.externalStatsLoading"
        @retry="emit('retry-context-stats')"
        :max-context-tokens="
          usageDisplay
            ? resolveChatInputBudget(
                usageDisplay.window,
                localParams.contextManagement?.maxContextTokens
              )
            : inputBudget
        "
        :simple="usageDisplay?.simple"
        :enabled="true"
        :has-active-post-processing-rules="hasActivePostProcessingRules"
        :compression="localParams.contextCompression"
      />

      <!-- 启用上下文限制 -->
      <div class="param-group">
        <label class="param-label">
          <span>自动裁剪历史</span>
          <el-switch
            :size="sidebar ? 'small' : 'default'"
            :model-value="localParams.contextManagement?.enabled !== false"
            @update:model-value="
              updateParameter('contextManagement', {
                enabled: $event,
                maxContextTokens:
                  localParams.contextManagement?.maxContextTokens ?? 0,
                retainedCharacters:
                  localParams.contextManagement?.retainedCharacters ?? 200,
              })
            "
          />
        </label>
        <div v-if="sidebar" class="param-desc">
          {{
            localParams.contextManagement?.enabled === false
              ? "保留全部历史，超限时提示你缩小范围。"
              : "超限时优先移除较早的消息。"
          }}
        </div>
        <div v-else class="param-desc">
          预算不足时优先移除较早的历史。关闭后保留历史，超过预算时会提示你缩小范围。
        </div>
      </div>

      <div
        class="param-group context-limit-setting"
        data-setting-id="parameters.contextManagement.maxContextTokens"
      >
        <div class="param-label">
          上下文上限
          <span class="param-value"
            >{{ inputBudget.toLocaleString() }} Token</span
          >
        </div>
        <div :class="{ 'context-limit-controls': sidebar }">
          <el-radio-group
            v-model="contextLimitMode"
            aria-label="上下文上限方式"
            size="small"
          >
            <el-radio-button value="model">跟随模型</el-radio-button>
            <el-radio-button value="custom">自定义</el-radio-button>
          </el-radio-group>
          <el-select
            v-if="contextLimitMode === 'custom'"
            :model-value="localParams.contextManagement?.maxContextTokens"
            aria-label="自定义上下文 Token 上限"
            :size="sidebar ? 'small' : 'default'"
            filterable
            allow-create
            default-first-option
            placeholder="选择预设或输入 Token 数"
            class="context-limit-input"
            @update:model-value="updateCustomContextLimit"
          >
            <el-option
              v-for="preset in contextLimitPresets"
              :key="preset.value"
              :label="preset.label"
              :value="preset.value"
            >
              <div class="context-limit-preset">
                <span>{{ preset.label }}</span>
                <span class="context-limit-preset-value">{{
                  preset.value.toLocaleString()
                }}</span>
              </div>
            </el-option>
          </el-select>
        </div>
        <div
          v-if="!sidebar || contextLimitMode === 'custom' || !modelContextLimit"
          class="param-desc"
        >
          <template v-if="sidebar && modelContextLimit">
            模型上限为
            {{ modelContextLimit.toLocaleString() }} Token，超出时按上限计算。
          </template>
          <template v-else-if="modelContextLimit">
            模型设置上限 {{ modelContextLimit.toLocaleString() }} Token。
            <template v-if="contextLimitMode === 'custom'"
              >取自定义值与模型上限中的较小值。</template
            >
            <template v-else>切换模型时自动跟随。</template>
          </template>
          <template v-else>
            当前模型未设置上下文上限，跟随模式使用 32,000 Token。
          </template>
        </div>
      </div>

      <!-- 截断保留字符数 -->
      <ParameterItem
        v-if="!sidebar && localParams.contextManagement?.enabled !== false"
        :config="retainedCharactersConfig"
        data-setting-id="parameters.contextManagement.retainedCharacters"
        :model-value="localParams.contextManagement?.retainedCharacters"
        :enabled="
          localParams.contextManagement?.retainedCharacters !== undefined
        "
        @update:enabled="
          updateParameter('contextManagement', {
            ...localParams.contextManagement,
            enabled: true,
            maxContextTokens:
              localParams.contextManagement?.maxContextTokens ?? 0,
            retainedCharacters: $event ? 100 : undefined,
          })
        "
        @update:model-value="
          updateParameter('contextManagement', {
            ...localParams.contextManagement,
            enabled: true,
            maxContextTokens:
              localParams.contextManagement?.maxContextTokens ?? 0,
            retainedCharacters: $event === null ? 0 : $event,
          })
        "
      />
    </ConfigSection>

    <!-- 上下文压缩分组 -->
    <ConfigSection
      v-if="showGroup('contextCompression')"
      data-setting-id="parameters.contextCompression"
      title="上下文压缩"
      :icon="Files"
      v-model:expanded="expandedGroups.contextCompression.value"
    >
      <ContextCompressionConfigPanel
        :model-value="localParams.contextCompression || {}"
        :input-budget="inputBudget"
        :model-output-limit="props.tokenLimits?.output"
        :compaction-status="compactionStatus"
        @open-tool-settings="emit('open-tool-settings')"
        @update:model-value="updateParameter('contextCompression', $event)"
      />
    </ConfigSection>

    <ConfigSection
      v-if="showGroup('contextCacheOptimization')"
      data-setting-id="parameters.contextCacheOptimization"
      title="上下文缓存优化"
      :icon="Connection"
      v-model:expanded="expandedGroups.contextCacheOptimization.value"
    >
      <div class="param-group">
        <label class="param-label">
          <span>自动上下文动静分离</span>
          <el-switch
            aria-label="自动上下文动静分离"
            :model-value="
              localParams.contextCacheOptimization?.enabled ?? false
            "
            @update:model-value="
              updateParameter('contextCacheOptimization', {
                ...localParams.contextCacheOptimization,
                enabled: !!$event,
              })
            "
          />
        </label>
        <div class="param-desc">
          将自动 Recall
          召回与工具运行环境放到本轮输入附近，静态工具说明保留在前部。
          动态内容使用 User
          参考数据块，指令层级随之调整。实际缓存读写可在上下文分析器中查看。
        </div>
      </div>
      <div class="param-group">
        <label class="param-label" for="context-cache-time-window"
          >预设时间宏窗口</label
        >
        <el-select
          id="context-cache-time-window"
          aria-label="预设时间宏窗口"
          :model-value="
            localParams.contextCacheOptimization?.timeWindowMinutes ?? 0
          "
          @update:model-value="
            updateParameter('contextCacheOptimization', {
              ...localParams.contextCacheOptimization,
              timeWindowMinutes: $event,
            })
          "
        >
          <el-option label="实时" :value="0" />
          <el-option label="5 分钟" :value="5" />
          <el-option label="10 分钟" :value="10" />
          <el-option label="30 分钟" :value="30" />
          <el-option label="1 小时" :value="60" />
        </el-select>
        <div class="param-desc">
          独立生效，覆盖预设中的日期和时间宏；虚拟时间先换算再对齐窗口。用户输入与历史消息保留原文。
        </div>
      </div>
    </ConfigSection>

    <!-- 上下文后处理管道分组 -->
    <ConfigSection
      v-if="showGroup('contextPostProcessing')"
      data-setting-id="parameters.contextPostProcessing"
      title="上下文后处理"
      :icon="Connection"
      v-model:expanded="expandedGroups.contextPostProcessing.value"
    >
      <PostProcessingPanel
        :model-value="localParams.contextPostProcessing?.rules"
        @update:model-value="
          (rules: any) => updateParameter('contextPostProcessing', { rules })
        "
      />
    </ConfigSection>

    <!-- 图片压缩分组 -->
    <ConfigSection
      v-if="showGroup('imageCompression')"
      data-setting-id="parameters.imageCompression"
      title="图片压缩"
      :icon="Image"
      v-model:expanded="expandedGroups.imageCompression.value"
    >
      <div class="param-group">
        <label class="param-label">
          <span>启用图片压缩</span>
          <el-switch
            :model-value="localParams.imageCompression?.enabled ?? false"
            @update:model-value="updateImageCompression('.enabled', $event)"
          />
        </label>
        <div class="param-desc">
          开启后，发送图片给 LLM 时自动进行压缩处理，节省 Token 和带宽。
        </div>
      </div>

      <template v-if="localParams.imageCompression?.enabled">
        <!-- 目标最大尺寸 -->
        <div class="param-group">
          <label class="param-label">
            <span>目标最大尺寸</span>
            <span class="param-value"
              >{{
                localParams.imageCompression?.maxDimension || "不限"
              }}px</span
            >
          </label>
          <el-slider
            :model-value="localParams.imageCompression?.maxDimension"
            :min="256"
            :max="8192"
            :step="128"
            :show-stops="false"
            style="width: 100%"
            @update:model-value="
              updateImageCompression('.maxDimension', $event || undefined)
            "
          />
          <div class="param-desc">
            图片宽高的最大像素值。超出将等比缩小。设为 0 或清空则不额外缩小。
          </div>
          <div
            style="display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap"
          >
            <el-tag
              size="small"
              style="cursor: pointer"
              @click="updateImageCompression('.maxDimension', 1024)"
              >1024</el-tag
            >
            <el-tag
              size="small"
              style="cursor: pointer"
              @click="updateImageCompression('.maxDimension', 2048)"
              >2048</el-tag
            >
            <el-tag
              size="small"
              style="cursor: pointer"
              @click="updateImageCompression('.maxDimension', 4096)"
              >4096</el-tag
            >
          </div>
        </div>

        <!-- 输出格式 -->
        <div class="param-group">
          <label class="param-label">
            <span>输出格式</span>
          </label>
          <el-select
            :model-value="localParams.imageCompression?.format || 'original'"
            @update:model-value="updateImageCompression('.format', $event)"
            style="width: 100%"
          >
            <el-option label="保持原格式" value="original" />
            <el-option label="JPEG（有损，压缩率高）" value="jpeg" />
            <el-option label="WebP（有损，支持透明）" value="webp" />
          </el-select>
          <div class="param-desc">
            <template
              v-if="
                (localParams.imageCompression?.format || 'original') === 'jpeg'
              "
            >
              JPEG 不支持透明通道，会丢失透明度。
            </template>
            <template
              v-else-if="
                (localParams.imageCompression?.format || 'original') === 'webp'
              "
            >
              WebP 支持透明通道，兼容性良好。
            </template>
            <template v-else> 保持图片原有的格式不变，仅做尺寸缩放。 </template>
          </div>
        </div>

        <!-- 质量（仅非 original 时显示） -->
        <div
          v-if="
            (localParams.imageCompression?.format || 'original') !== 'original'
          "
          class="param-group"
        >
          <label class="param-label">
            <span>图片质量</span>
            <span class="param-value"
              >{{
                Math.round(
                  (localParams.imageCompression?.quality ?? 0.85) * 100
                )
              }}%</span
            >
          </label>
          <el-slider
            :model-value="localParams.imageCompression?.quality ?? 0.85"
            :min="0.1"
            :max="1.0"
            :step="0.05"
            style="width: 100%"
            @update:model-value="updateImageCompression('.quality', $event)"
          />
          <div class="param-desc">
            值越高画质越好，文件也越大。85% 是较好的平衡点。
          </div>
        </div>
      </template>
    </ConfigSection>

    <!-- Gemini 安全设置分组 -->
    <ConfigSection
      v-if="showGroup('safetySettings') && showSafetySettings"
      data-setting-id="parameters.safetySettings"
      title="Gemini 安全设置"
      :icon="Shield"
      v-model:expanded="expandedGroups.safetySettings.value"
    >
      <SafetySettingsPanel
        :model-value="localParams.safetySettings"
        @update:model-value="updateParameter('safetySettings', $event)"
      />
    </ConfigSection>

    <!-- 特殊功能分组 -->
    <ConfigSection
      v-if="showGroup('special') && specialConfigs.length > 0"
      data-setting-id="parameters.special"
      title="特殊功能"
      :icon="MagicStick"
      v-model:expanded="expandedGroups.special.value"
    >
      <ParameterItem
        v-for="config in specialConfigs"
        :key="config.key"
        :config="config"
        :data-setting-id="`parameters.${config.key}`"
        :model-value="localParams[config.key]"
        :enabled="isParameterEnabled(config.key)"
        @update:model-value="updateParameter(config.key, $event)"
        @update:enabled="toggleParameterEnabled(config.key, $event)"
        :overrides="overrides[config.key as keyof typeof overrides]"
      />

      <div class="param-hint">
        在智能体的「能力与执行 →
        工具与方法」中配置工具调用。结构化输出等请求参数可在下方「自定义参数」中按模型接口要求填写。
      </div>
    </ConfigSection>

    <!-- 自定义参数分组 -->
    <ConfigSection
      v-if="showGroup('custom')"
      data-setting-id="parameters.custom"
      title="自定义参数"
      :icon="CirclePlus"
      v-model:expanded="expandedGroups.custom.value"
    >
      <CustomParamsPanel
        :model-value="localParams.custom"
        @update:model-value="updateParameter('custom', $event)"
      />
    </ConfigSection>
  </div>
</template>

<style scoped>
.model-parameters-editor {
  width: 100%;
}
.model-parameters-editor.compact {
  font-size: 12px;
}

.param-group:not(:first-child) {
  margin-top: 12px;
  padding-top: 12px;
  border-top: var(--border-width) solid var(--border-color);
}

.param-label {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-color);
}

.param-value {
  font-size: 12px;
  color: var(--el-color-primary);
  font-weight: 600;
}

.param-desc {
  margin-top: 6px;
  font-size: 11px;
  color: var(--text-color-light);
  line-height: 1.4;
}

.param-hint {
  margin-top: 12px;
  font-size: 12px;
  color: var(--text-color-light);
  line-height: 1.5;
}

.context-limit-input {
  display: flex;
  width: 100%;
  margin-top: 12px;
}

.sidebar-context .param-group:not(:first-child) {
  border-top: 1px solid color-mix(in srgb, var(--text-color) 13%, transparent);
  padding-top: 10px;
}

.sidebar-context .param-label {
  margin-bottom: 4px;
}

.sidebar-context .param-value {
  font-variant-numeric: tabular-nums;
  color: var(--text-color);
}

.sidebar-context .param-desc {
  color: var(--text-color-secondary);
  line-height: 1.5;
}

.sidebar-context :deep(.el-switch) {
  --el-switch-off-color: color-mix(in srgb, var(--text-color) 28%, transparent);
}

.context-limit-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.context-limit-controls .context-limit-input {
  display: block;
  flex: 1 1 110px;
  min-width: 0;
  margin-top: 0;
}

.context-limit-preset {
  display: flex;
  justify-content: space-between;
  gap: 24px;
}

.context-limit-preset-value {
  color: var(--text-color-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.empty-hint {
  padding: 20px;
  text-align: center;
  color: var(--text-color-secondary);
  font-size: 12px;
  background: var(--container-bg);
  border-radius: 8px;
  border: 1px dashed var(--border-color);
}
</style>
