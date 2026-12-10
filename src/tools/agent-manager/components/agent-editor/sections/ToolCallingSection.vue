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
import ParallelExecutionLabel from "@/tools/tool-calling/components/ParallelExecutionLabel.vue";
import { inject, computed, ref, onMounted, type Ref } from "vue";
import {
  CopyDocument,
  Files,
  InfoFilled,
  Search,
  QuestionFilled,
} from "@element-plus/icons-vue";
import { useToolCalling } from "@/tools/tool-calling/composables/useToolCalling";
import ToolCallingHelpDialog from "@/tools/llm-chat/components/common/ToolCallingHelpDialog.vue";
import { useToolSearch } from "@/tools/tool-calling/composables/useToolSearch";
import { someEnabledPresetText } from "@/shared/chat/preset-content";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import type { ChatToolFormatMode } from "@/shared/chat/tool-delivery";
import { getDecisionChannelSettings } from "@/services/decision-arbiter/channelConfig";
import {
  DEFAULT_DECISION_ARBITRATION_CONFIG,
  type DecisionEngine,
} from "@/services/decision-arbiter/types";
import ApprovalModelSettings from "@/tools/tool-calling/components/ApprovalModelSettings.vue";
import DecisionPlayground from "@/tools/tool-calling/components/DecisionPlayground.vue";
import { customMessage } from "@/utils/customMessage";
import { writeText, readText } from "@/platform/native/clipboard";
import ToolCallingItem from "./ToolCallingItem.vue";
import { retiredAgentToolName } from "@/shared/runtime/retired-agent-tools";
import { toolCatalog } from "@/services/tool-catalog";
import { toolPresentationRegistry } from "@/presentation/tools";

// 宏示例常量（避免格式化工具添加空格）
const toolsMacro = "{{tools}}";
const toolPromptMacro = "{{tool_prompt}}";
const toolsParamMacro = "{{tools::id}}";

const editForm = inject<any>("agent-edit-form");
const activeTab = inject<Ref<string>>("active-tab");

const toolDeliveryOptions = [
  {
    value: "auto",
    label: "自动",
    description: "按渠道和模型能力优先使用原生函数，其余使用 VCP 文本。",
  },
  {
    value: "text",
    label: "VCP 文本",
    description:
      "通过文本调用工具。直连模型时由 AIO 执行，经 VCP 调用 AIO 方法时需先在 VCP 注册。",
  },
  {
    value: "native",
    label: "模型原生",
    description:
      "由 AIO 执行勾选的原生函数。经 VCP 时，还可使用角色预设中的 VCP 文本工具。",
  },
] as const satisfies readonly {
  value: ChatToolFormatMode;
  label: string;
  description: string;
}[];

const toolDeliveryHelpVisible = ref(false);
const toolDeliveryMenuOpen = ref(false);
const selectedToolDeliveryMode = computed<ChatToolFormatMode>(
  () => editForm.toolCallConfig?.formatMode ?? "text"
);
const selectedToolDeliveryDescription = computed(
  () =>
    (
      toolDeliveryOptions.find(
        (option) => option.value === selectedToolDeliveryMode.value
      ) ?? toolDeliveryOptions[0]
    ).description
);
function dismissToolDeliveryHelp(event: KeyboardEvent) {
  if (!toolDeliveryHelpVisible.value) return;
  event.stopPropagation();
  toolDeliveryHelpVisible.value = false;
}

const canUseTextToolPrompt = computed(
  () => selectedToolDeliveryMode.value !== "native"
);

// 宏检查
const isToolsMacroMissing = computed(() => {
  if (!editForm.toolCallConfig?.enabled || !canUseTextToolPrompt.value)
    return false;
  return !someEnabledPresetText(
    editForm.presetMessages ?? [],
    editForm.presetGroups ?? [],
    (text) => /\{\{\s*(?:tools|tool_prompt)\s*(?:::[^{}]*)?\}\}/.test(text)
  );
});

const switchToPersonality = () => {
  if (activeTab) {
    activeTab.value = "personality";
  }
};

// 工具发现逻辑
const { getDiscoveredMethods } = useToolCalling();
const discoveredTools = computed(() => getDiscoveredMethods());
const catalogError = toolCatalog.error;
const refreshingCatalog = ref(false);
const unavailableBindings = computed(() => {
  if (catalogError.value || !toolCatalog.isReady()) return [];
  const config = editForm?.toolCallConfig;
  return Object.entries(config?.toolToggles ?? {}).flatMap(([id, enabled]) => {
    const descriptor = toolCatalog.get(id);
    if (
      descriptor?.enabled &&
      descriptor.methods.some((method) => method.agentCallable)
    )
      return [];
    if (enabled !== true || (!descriptor && retiredAgentToolName(id)))
      return [];
    return [
      {
        id,
        name:
          descriptor?.name ??
          toolPresentationRegistry.get(id)?.toolConfig?.name ??
          id,
        status: descriptor ? "当前不可用" : "待接入或未加载",
      },
    ];
  });
});
async function refreshCatalog() {
  refreshingCatalog.value = true;
  try {
    await toolCatalog.refresh();
  } catch {
    /* Inline retry remains visible. */
  } finally {
    refreshingCatalog.value = false;
  }
}
function disableUnavailableBinding(id: string) {
  ensureConfig();
  editForm.toolCallConfig.toolToggles[id] = false;
}
onMounted(refreshCatalog);

const searchQuery = ref("");
const { filteredTools } = useToolSearch(discoveredTools, searchQuery);

// 展开配置的工具ID
const expandedToolId = ref<string | null>(null);
const advancedTools = ref(false);
const showHelpDialog = ref(false);
const activeToolPage = ref<"tools" | "approval">("tools");
const approvalModelSettings = ref<InstanceType<
  typeof ApprovalModelSettings
> | null>(null);
defineExpose({
  async flushSettings() {
    return (await approvalModelSettings.value?.flushSettings()) ?? true;
  },
});

const ensureConfig = () => {
  if (!editForm) return;
  if (!editForm.toolCallConfig) {
    editForm.toolCallConfig = JSON.parse(
      JSON.stringify(DEFAULT_TOOL_CALL_CONFIG)
    );
  }
  if (!editForm.toolCallConfig.toolToggles) {
    editForm.toolCallConfig.toolToggles = {};
  }
  if (!editForm.toolCallConfig.autoApproveTools) {
    editForm.toolCallConfig.autoApproveTools = {};
  }
  if (!editForm.toolCallConfig.toolSettings) {
    editForm.toolCallConfig.toolSettings = {};
  }
  if (!editForm.toolCallConfig.methodToggles) {
    editForm.toolCallConfig.methodToggles = {};
  }
  if (!editForm.toolCallConfig.autoApproveMethods) {
    editForm.toolCallConfig.autoApproveMethods = {};
  }
  if (editForm.toolCallConfig.autoInjectIfMacroMissing === undefined) {
    editForm.toolCallConfig.autoInjectIfMacroMissing = false;
  }
  if (!editForm.toolCallConfig.overrides) {
    editForm.toolCallConfig.overrides = {};
  }
  if (editForm.toolCallConfig.rateLimitEnabled === undefined) {
    editForm.toolCallConfig.rateLimitEnabled = false;
  }
  if (editForm.toolCallConfig.rateLimitInterval === undefined) {
    editForm.toolCallConfig.rateLimitInterval = 0;
  }
};

const defaultCallTimeout = computed<number>({
  get: () =>
    editForm.toolCallConfig?.timeout > 0
      ? editForm.toolCallConfig.timeout
      : DEFAULT_TOOL_CALL_CONFIG.timeout,
  set: (value) => {
    ensureConfig();
    editForm.toolCallConfig.timeout = value;
  },
});

const approvalEngine = ref<DecisionEngine>(
  getDecisionChannelSettings().engine ?? "jev"
);
const usesJevArbitration = computed(() => approvalEngine.value !== "llm");
const approvalChannel = ref(getDecisionChannelSettings());
const approveAll = computed<boolean>({
  get: () => editForm?.toolCallConfig?.approveAll === true,
  set: (value) => {
    ensureConfig();
    editForm.toolCallConfig.approveAll = value;
  },
});
const playgroundConfig = computed(() => ({
  ...DEFAULT_DECISION_ARBITRATION_CONFIG,
  ...editForm?.toolCallConfig?.decisionArbitration,
}));

// 开关与后台使用同一 enabled 字段；切换时保留已配置的策略。
const arbitrationEnabled = computed({
  get: () => editForm?.toolCallConfig?.decisionArbitration?.enabled === true,
  set: (val: boolean) => {
    ensureConfig();
    editForm.toolCallConfig.decisionArbitration = {
      ...DEFAULT_DECISION_ARBITRATION_CONFIG,
      ...editForm.toolCallConfig.decisionArbitration,
      enabled: val,
    };
  },
});

type ArbitrationNumericKey =
  | "autoRiskThreshold"
  | "denyRiskThreshold"
  | "intentThreshold"
  | "confidenceThreshold"
  | "forceApprovalRiskThreshold";

function resetArbitrationThresholds() {
  ensureConfig();
  editForm.toolCallConfig.decisionArbitration = {
    ...playgroundConfig.value,
    autoRiskThreshold: DEFAULT_DECISION_ARBITRATION_CONFIG.autoRiskThreshold,
    denyRiskThreshold: DEFAULT_DECISION_ARBITRATION_CONFIG.denyRiskThreshold,
    intentThreshold: DEFAULT_DECISION_ARBITRATION_CONFIG.intentThreshold,
    confidenceThreshold:
      DEFAULT_DECISION_ARBITRATION_CONFIG.confidenceThreshold,
    forceApprovalRiskThreshold:
      DEFAULT_DECISION_ARBITRATION_CONFIG.forceApprovalRiskThreshold,
  };
}

// 阈值为 0-1 小数，滑杆使用 0-100 整数
const toPercentModel = (key: ArbitrationNumericKey, maxPercent = 100) =>
  computed<number>({
    get: () =>
      Math.round(
        (editForm.toolCallConfig.decisionArbitration?.[key] ??
          DEFAULT_DECISION_ARBITRATION_CONFIG[key]) * 100
      ),
    set: (val: number) => {
      ensureConfig();
      const arb = editForm.toolCallConfig.decisionArbitration;
      if (!arb) return;
      arb[key] = Math.min(maxPercent, Math.max(0, val)) / 100;
    },
  });

const autoRiskPercent = toPercentModel("autoRiskThreshold");
const denyRiskPercent = toPercentModel("denyRiskThreshold");
const intentPercent = toPercentModel("intentThreshold");
const confidencePercent = toPercentModel("confidenceThreshold");
const forceApprovalRiskPercent = toPercentModel("forceApprovalRiskThreshold");

const arbitrationMode = computed<"gray-zone" | "aggressive">({
  get: () => editForm.toolCallConfig.decisionArbitration?.mode ?? "gray-zone",
  set: (val: "gray-zone" | "aggressive") => {
    ensureConfig();
    const arb = editForm.toolCallConfig.decisionArbitration;
    if (arb) arb.mode = val;
  },
});

const autoApproveExternal = computed<boolean>({
  get: () =>
    editForm.toolCallConfig.decisionArbitration?.autoApproveExternalSources ??
    false,
  set: (val: boolean) => {
    ensureConfig();
    const arb = editForm.toolCallConfig.decisionArbitration;
    if (arb) arb.autoApproveExternalSources = val;
  },
});

// 初始化时确保配置完整
ensureConfig();

// 切换配置展开状态
const toggleToolSettings = (toolId: string) => {
  if (expandedToolId.value === toolId) {
    expandedToolId.value = null;
  } else {
    expandedToolId.value = toolId;
    ensureConfig();
  }
};

// 复制所有工具配置
const copyAllToolSettings = async () => {
  ensureConfig();
  try {
    await writeText(
      JSON.stringify(editForm.toolCallConfig.toolSettings, null, 2)
    );
    customMessage.success("所有工具配置已复制");
  } catch (e) {
    customMessage.error("复制失败");
  }
};

// 粘贴所有工具配置
const pasteAllToolSettings = async () => {
  try {
    const text = await readText();
    if (!text) return;
    const settings = JSON.parse(text);
    if (typeof settings !== "object") throw new Error("无效的配置格式");

    ensureConfig();
    editForm.toolCallConfig.toolSettings = settings;
    customMessage.success("所有工具配置已同步");
  } catch (e) {
    customMessage.error("粘贴失败：无效的 JSON 格式");
  }
};
</script>

<template>
  <div class="agent-section">
    <div class="section-group" data-setting-id="toolCalling">
      <div class="section-header">
        <div
          class="section-group-title"
          style="display: flex; align-items: center; gap: 6px"
        >
          <span>AIO 工具调用</span>
          <el-button
            link
            :icon="QuestionFilled"
            style="
              font-size: 16px;
              color: var(--el-text-color-secondary);
              padding: 0;
            "
            @click="showHelpDialog = true"
          />
        </div>
        <el-switch
          aria-label="启用 AIO 工具调用"
          v-model="editForm.toolCallConfig.enabled"
          @change="ensureConfig"
        />
      </div>
      <el-tabs
        v-if="editForm.toolCallConfig"
        v-model="activeToolPage"
        class="tool-settings-tabs"
      >
        <el-tab-pane label="工具配置" name="tools">
          <div v-if="canUseTextToolPrompt" class="form-hint">
            使用文本投递时，可在角色设定中通过
            <code>{{ toolPromptMacro }}</code>
            加入工具定义和调用说明，或通过
            <code>{{ toolsParamMacro }}</code>
            指定工具。
          </div>

          <!-- 宏缺失警告 -->
          <transition name="el-zoom-in-top">
            <div v-if="isToolsMacroMissing" class="macro-warning-alert">
              <el-alert
                :type="
                  editForm.toolCallConfig.autoInjectIfMacroMissing
                    ? 'info'
                    : 'warning'
                "
                :closable="false"
                show-icon
              >
                <template #title>
                  <div class="alert-title-content">
                    <span
                      v-if="editForm.toolCallConfig.autoInjectIfMacroMissing"
                    >
                      自动注入已启用
                    </span>
                    <span v-else>
                      提示词中未发现 <code>{{ toolsMacro }}</code> 宏
                    </span>
                    <div class="alert-actions">
                      <el-button
                        v-if="!editForm.toolCallConfig.autoInjectIfMacroMissing"
                        type="primary"
                        size="small"
                        @click="
                          editForm.toolCallConfig.autoInjectIfMacroMissing = true
                        "
                      >
                        立即开启保底注入
                      </el-button>
                      <el-button
                        link
                        type="primary"
                        size="small"
                        @click="switchToPersonality"
                      >
                        前往编辑提示词
                      </el-button>
                    </div>
                  </div>
                </template>
                <template #default>
                  <span v-if="editForm.toolCallConfig.autoInjectIfMacroMissing">
                    工具定义将自动注入到对话历史之前。你也可以在"角色设定"中手动添加
                    <code>{{ toolsMacro }}</code> 宏以精确控制注入位置。
                  </span>
                  <span v-else>
                    智能体需要此宏来感知当前启用的工具定义。你可以开启"自动注入"，或在"角色设定"中手动添加此宏。
                  </span>
                </template>
              </el-alert>
            </div>
          </transition>

          <div class="tool-config-grid">
            <el-form-item label="工具投递">
              <template #label>
                <span class="tool-delivery-label">
                  <span>工具投递</span>
                  <el-tooltip
                    :visible="toolDeliveryHelpVisible"
                    placement="top"
                    :enterable="false"
                  >
                    <template #content>
                      <div class="tool-delivery-option-tip">
                        {{ selectedToolDeliveryDescription }}
                      </div>
                    </template>
                    <span
                      class="tool-delivery-help"
                      role="button"
                      tabindex="0"
                      aria-label="当前工具投递方式说明"
                      @mouseenter="toolDeliveryHelpVisible = true"
                      @mouseleave="toolDeliveryHelpVisible = false"
                      @focus="toolDeliveryHelpVisible = true"
                      @blur="toolDeliveryHelpVisible = false"
                      @click.stop.prevent="toolDeliveryHelpVisible = true"
                      @keydown.enter.prevent="toolDeliveryHelpVisible = true"
                      @keydown.space.prevent="toolDeliveryHelpVisible = true"
                      @keydown.esc="dismissToolDeliveryHelp"
                    >
                      <el-icon :size="14"><InfoFilled /></el-icon>
                    </span>
                  </el-tooltip>
                </span>
              </template>
              <el-select
                v-model="editForm.toolCallConfig.formatMode"
                aria-label="工具投递"
                placeholder="VCP 文本"
                @visible-change="toolDeliveryMenuOpen = $event"
              >
                <el-option
                  v-for="option in toolDeliveryOptions"
                  :key="option.value"
                  :label="option.label"
                  :value="option.value"
                  :aria-label="`${option.label}：${option.description}`"
                >
                  <el-tooltip
                    :disabled="!toolDeliveryMenuOpen"
                    placement="right"
                    :fallback-placements="['left', 'bottom', 'top']"
                    :show-after="250"
                    :hide-after="0"
                    :enterable="false"
                  >
                    <template #content>
                      <div class="tool-delivery-option-tip">
                        {{ option.description }}
                      </div>
                    </template>
                    <span class="tool-delivery-option-label">
                      {{ option.label }}
                    </span>
                  </el-tooltip>
                </el-option>
              </el-select>
            </el-form-item>

            <el-form-item label="自动批准">
              <template #label>
                <el-tooltip placement="top" :show-after="200">
                  <template #content>
                    <div class="tool-setting-help">
                      <div>
                        开启：下方允许自动批准的工具或方法可直接执行，其余调用进入审批流程。
                      </div>
                      <div>关闭：工具调用均进入审批流程。</div>
                      <div>
                        若启用「AI 自动审批」，待审批调用会先交给 AI
                        审核，需要人工确认时再提示你。
                      </div>
                    </div>
                  </template>
                  <span class="tool-setting-label" tabindex="0">
                    <span>自动批准</span>
                    <el-icon :size="14"><InfoFilled /></el-icon>
                  </span>
                </el-tooltip>
              </template>
              <el-switch
                aria-label="自动批准工具调用"
                :disabled="approveAll"
                v-model="editForm.toolCallConfig.mode"
                active-value="auto"
                inactive-value="manual"
              />
            </el-form-item>

            <el-form-item label="并行执行">
              <template #label><ParallelExecutionLabel /></template>
              <el-switch
                aria-label="并行执行工具调用"
                v-model="editForm.toolCallConfig.parallelExecution"
              />
            </el-form-item>

            <el-form-item label="最大迭代">
              <template #label>
                <el-tooltip placement="top" :show-after="200">
                  <template #content>
                    <div class="tool-setting-help">
                      <div>
                        一次回复中连续执行工具调用的轮次上限，同一轮可包含多个工具调用。
                      </div>
                      <div>
                        达到上限后停止自动续答，可从已有工具结果重新回复。调大可支持更长的任务，也会增加耗时与模型用量。
                      </div>
                    </div>
                  </template>
                  <span class="tool-setting-label" tabindex="0">
                    <span>最大迭代</span>
                    <el-icon :size="14"><InfoFilled /></el-icon>
                  </span>
                </el-tooltip>
              </template>
              <el-input-number
                aria-label="最大工具调用轮次"
                v-model="editForm.toolCallConfig.maxIterations"
                :min="1"
                size="small"
              />
            </el-form-item>

            <el-form-item label="默认超时 (ms)">
              <template #label>
                <el-tooltip placement="top" :show-after="200">
                  <template #content>
                    <div class="tool-setting-help">
                      <div>普通工具单次执行的默认时长，30000 ms = 30 秒。</div>
                      <div>
                        工具自身的默认时长和独立计时规则优先；进程与会话 Shell
                        使用本次调用的超时参数。
                      </div>
                      <div>等待审批时暂停计时；超时后请求停止并提示错误。</div>
                    </div>
                  </template>
                  <span class="tool-setting-label" tabindex="0">
                    <span>默认超时 (ms)</span>
                    <el-icon :size="14"><InfoFilled /></el-icon>
                  </span>
                </el-tooltip>
              </template>
              <el-input-number
                aria-label="默认调用超时（毫秒）"
                v-model="defaultCallTimeout"
                :min="1000"
                :max="2147483647"
                :step="5000"
                size="small"
              />
            </el-form-item>

            <el-form-item v-if="canUseTextToolPrompt" label="角色转换">
              <template #label>
                <el-tooltip
                  content="开启后，工具执行结果将以“用户”身份发送给模型。适用于不支持工具角色的纯文本协议（如 VCP）。"
                  placement="top"
                >
                  <div style="display: flex; align-items: center; gap: 4px">
                    <span>角色转换</span>
                    <el-icon :size="14"><InfoFilled /></el-icon>
                  </div>
                </el-tooltip>
              </template>
              <el-switch
                v-model="editForm.toolCallConfig.convertToolRoleToUser"
              />
            </el-form-item>

            <el-form-item v-if="canUseTextToolPrompt" label="保底注入">
              <template #label>
                <el-tooltip
                  content="使用文本投递时，若预设没有工具宏，自动在对话历史前加入工具提示。"
                  placement="top"
                >
                  <div style="display: flex; align-items: center; gap: 4px">
                    <span>保底注入</span>
                    <el-icon :size="14"><InfoFilled /></el-icon>
                  </div>
                </el-tooltip>
              </template>
              <el-switch
                v-model="editForm.toolCallConfig.autoInjectIfMacroMissing"
              />
            </el-form-item>

            <el-form-item label="频率限制 (s)">
              <template #label>
                <el-tooltip
                  content="设置 API 请求的最小间隔时间（秒）。设置为 0 可禁用。"
                  placement="top"
                >
                  <div style="display: flex; align-items: center; gap: 4px">
                    <span>频率限制 (s)</span>
                    <el-icon :size="14"><InfoFilled /></el-icon>
                  </div>
                </el-tooltip>
              </template>
              <el-input-number
                v-model="editForm.toolCallConfig.rateLimitInterval"
                :min="0"
                :max="30"
                size="small"
                @change="ensureConfig"
              />
            </el-form-item>

            <el-form-item label="结束时限速">
              <template #label>
                <el-tooltip
                  content="开启后，在 API 流结束后开始计算速率限制间隔；否则从请求开始时计算。"
                  placement="top"
                >
                  <div style="display: flex; align-items: center; gap: 4px">
                    <span>结束时限速</span>
                    <el-icon :size="14"><InfoFilled /></el-icon>
                  </div>
                </el-tooltip>
              </template>
              <el-switch
                v-model="editForm.toolCallConfig.rateLimitEnabled"
                :disabled="!editForm.toolCallConfig.rateLimitInterval"
                @change="ensureConfig"
              />
            </el-form-item>
          </div>

          <!-- 工具发现列表 -->
          <div class="discovered-tools-box">
            <div class="box-header">
              <div class="box-title-group">
                <span class="box-title">可用工具列表</span>
                <div class="header-actions">
                  <el-tooltip
                    content="复制所有工具配置"
                    placement="top"
                    :show-after="500"
                  >
                    <el-button
                      link
                      :icon="CopyDocument"
                      @click="copyAllToolSettings"
                    />
                  </el-tooltip>
                  <el-tooltip
                    content="粘贴所有工具配置"
                    placement="top"
                    :show-after="500"
                  >
                    <el-button
                      link
                      :icon="Files"
                      @click="pasteAllToolSettings"
                    />
                  </el-tooltip>
                </div>
              </div>
              <div class="box-actions">
                <div class="action-item">
                  <span class="form-hint">默认启用:</span>
                  <el-switch
                    v-model="editForm.toolCallConfig.defaultToolEnabled"
                    size="small"
                  />
                </div>
                <div class="action-item">
                  <span class="form-hint">默认自动批准:</span>
                  <el-switch
                    v-model="editForm.toolCallConfig.defaultAutoApprove"
                    size="small"
                  />
                </div>
              </div>
            </div>

            <!-- 搜索栏独立出来 -->
            <div class="box-search-bar">
              <el-input
                v-model="searchQuery"
                placeholder="搜索工具名称、ID、方法或描述..."
                size="small"
                clearable
                :prefix-icon="Search"
              />
              <el-button
                size="small"
                :aria-pressed="advancedTools"
                @click="advancedTools = !advancedTools"
              >
                {{ advancedTools ? "收起高级选项" : "高级选项" }}
              </el-button>
            </div>

            <div v-if="catalogError" class="catalog-notice" role="alert">
              <span>工具连接失败：{{ catalogError }}</span>
              <el-button
                size="small"
                :loading="refreshingCatalog"
                @click="refreshCatalog"
                >重试</el-button
              >
            </div>
            <div
              v-else-if="unavailableBindings.length"
              class="catalog-notice catalog-notice--bindings"
              role="status"
            >
              <div
                v-for="tool in unavailableBindings"
                :key="tool.id"
                class="alert-actions"
              >
                <span>{{ tool.name }} · {{ tool.status }}</span>
                <el-button
                  size="small"
                  @click="disableUnavailableBinding(tool.id)"
                >
                  停用绑定
                </el-button>
              </div>
            </div>

            <div v-if="filteredTools.length === 0" class="empty-tools">
              <el-empty
                :image-size="40"
                :description="
                  searchQuery ? '未找到匹配结果' : '未发现可调用的工具方法'
                "
              />
            </div>

            <div v-else class="tools-list">
              <ToolCallingItem
                v-for="tool in filteredTools"
                :key="tool.toolId"
                :tool="tool"
                :delivery-mode="selectedToolDeliveryMode"
                :advanced="advancedTools"
                :expanded="expandedToolId === tool.toolId"
                @toggle-expand="toggleToolSettings(tool.toolId)"
              />
            </div>
          </div>
        </el-tab-pane>
        <el-tab-pane label="审批设置" name="approval" lazy>
          <div class="arbitration-card">
            <div class="arbitration-card-header">
              <div class="arbitration-card-title">全部通过</div>
              <el-switch v-model="approveAll" aria-label="全部通过工具审批" />
            </div>
            <p class="form-hint">
              当前智能体的工具调用、文件访问、命令和脚本直接执行，跳过 AI
              审核与人工确认。随智能体设置保存。
            </p>
            <el-alert
              v-if="approveAll"
              type="warning"
              :closable="false"
              show-icon
              title="已启用全部通过，工具将按当前系统账户权限执行；进程逐次确认及拒绝规则也会跳过。"
            />
          </div>
          <!-- AI 自动审批：全局模型配置与智能体策略 -->
          <div v-show="!approveAll" class="arbitration-card">
            <div class="arbitration-card-header">
              <div class="arbitration-card-title">
                <span>AI 自动审批</span>
                <el-tooltip
                  content="审批前先由配置的模型审核。JEV 按阈值批准、拒绝或转人工；普通 LLM 的拒绝建议与不确定结果交由人工确认。默认关闭。"
                  placement="top"
                >
                  <el-icon
                    :size="14"
                    style="color: var(--el-text-color-secondary)"
                    ><InfoFilled
                  /></el-icon>
                </el-tooltip>
              </div>
              <el-switch v-model="arbitrationEnabled" />
            </div>
            <template v-if="arbitrationEnabled">
              <ApprovalModelSettings
                ref="approvalModelSettings"
                @engine-change="approvalEngine = $event"
                @channel-change="approvalChannel = $event"
              />
              <div class="form-hint" style="margin-bottom: 8px">
                以下审批策略仅用于当前智能体，随智能体设置一起保存。
              </div>
              <el-form label-position="top" size="small">
                <el-form-item label="仲裁策略模式">
                  <el-radio-group v-model="arbitrationMode">
                    <el-radio-button value="gray-zone">
                      保守灰区（推荐）
                    </el-radio-button>
                    <el-radio-button value="aggressive"
                      >激进模式</el-radio-button
                    >
                  </el-radio-group>
                </el-form-item>
                <el-alert
                  v-if="arbitrationMode === 'aggressive'"
                  type="warning"
                  :closable="false"
                  show-icon
                  title="激进模式会审核命令、脚本及检测到风险的操作，结合任务授权决定是否放行。JEV 沿用强制审批风险上限，普通 LLM 要求用户已明确授权。"
                  style="margin-bottom: 12px"
                />
                <div v-if="usesJevArbitration" class="threshold-header">
                  <span>JEV 风险阈值</span>
                  <el-button size="small" @click="resetArbitrationThresholds">
                    恢复默认阈值
                  </el-button>
                </div>
                <div
                  v-if="usesJevArbitration"
                  class="tool-config-grid arbitration-threshold-grid"
                >
                  <el-form-item label="自动放行风险上限 (%)">
                    <el-slider
                      v-model="autoRiskPercent"
                      show-input
                      :show-input-controls="false"
                      :min="0"
                      :max="100"
                      :step="1"
                      style="width: 100%"
                    />
                    <p class="threshold-hint">
                      风险评分在此值以内，且模型建议批准、意图与置信度达标时自动放行。调低会增加人工确认。
                    </p>
                  </el-form-item>
                  <el-form-item label="风险自动拒绝下限 (%)">
                    <el-slider
                      v-model="denyRiskPercent"
                      show-input
                      :show-input-controls="false"
                      :min="0"
                      :max="100"
                      :step="1"
                      style="width: 100%"
                    />
                    <p class="threshold-hint">
                      风险达到此值且置信度达标时自动拒绝；模型同时建议批准时转人工。调低会拦截更多操作。
                    </p>
                  </el-form-item>
                  <el-form-item label="意图一致性最低要求 (%)">
                    <el-slider
                      v-model="intentPercent"
                      show-input
                      :show-input-controls="false"
                      :min="0"
                      :max="100"
                      :step="1"
                      style="width: 100%"
                    />
                    <p class="threshold-hint">
                      操作与用户要求的符合程度，达到此值才可自动放行。调高会增加人工确认。
                    </p>
                  </el-form-item>
                  <el-form-item label="裁决置信度最低要求 (%)">
                    <el-slider
                      v-model="confidencePercent"
                      show-input
                      :show-input-controls="false"
                      :min="0"
                      :max="100"
                      :step="1"
                      style="width: 100%"
                    />
                    <p class="threshold-hint">
                      模型对裁决的把握程度，低于此值统一转人工；自动批准与拒绝都受此值约束。
                    </p>
                  </el-form-item>
                  <el-form-item
                    v-if="arbitrationMode === 'aggressive'"
                    label="强制审批放行风险上限 (%)"
                  >
                    <el-slider
                      v-model="forceApprovalRiskPercent"
                      show-input
                      :show-input-controls="false"
                      :min="0"
                      :max="100"
                      :step="1"
                      style="width: 100%"
                    />
                    <p class="threshold-hint">
                      命令、脚本等强制审批操作使用此上限与普通放行上限中较低的值。超出后转人工。
                    </p>
                  </el-form-item>
                </div>
                <div
                  v-if="!usesJevArbitration"
                  class="form-hint"
                  style="margin-bottom: 12px"
                >
                  普通 LLM
                  按操作风险和用户授权审核：低风险且符合用户意图的请求可自动批准；模型建议拒绝或信息不足时，展示原因并转人工确认。
                </div>
                <el-form-item label="外部来源安全防线">
                  <div class="arbitration-external-row">
                    <el-switch v-model="autoApproveExternal" />
                    <span class="form-hint">
                      允许 VCP /
                      外部协同工具调用自动放行；关闭时外部来源仅提供模型
                      建议，必须人工确认。
                    </span>
                  </div>
                </el-form-item>
              </el-form>
              <DecisionPlayground
                v-if="usesJevArbitration"
                :config="playgroundConfig"
                :channel="approvalChannel"
              />
            </template>
          </div>
        </el-tab-pane>
      </el-tabs>
    </div>

    <!-- 说明弹窗 -->
    <ToolCallingHelpDialog v-model="showHelpDialog" />
  </div>
</template>

<style scoped>
.section-group {
  margin-bottom: 24px;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.section-group-title {
  font-size: 16px;
  font-weight: bold;
}

.form-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
  line-height: 1.6;
  margin-bottom: 12px;
}

.macro-warning-alert {
  margin-bottom: 16px;
}

.alert-title-content {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 12px;
}

.alert-title-content code {
  color: var(--el-color-primary);
  font-weight: bold;
  margin: 0 4px;
}

.alert-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.tool-config-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 8px 24px;
  margin-bottom: 16px;
  padding: 16px;
  background: var(--container-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
}

.tool-delivery-label,
.tool-delivery-help {
  display: inline-flex;
  align-items: center;
}

.tool-delivery-label {
  gap: 4px;
}

.tool-delivery-help {
  cursor: help;
}

.tool-delivery-help:focus-visible {
  outline: 1px solid var(--el-color-primary);
  outline-offset: 2px;
  border-radius: 50%;
}

.tool-delivery-option-label {
  display: block;
}

.tool-delivery-option-tip {
  max-width: min(240px, calc(100vw - 44px));
  line-height: 1.5;
}

.tool-setting-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: help;
}

.tool-setting-help {
  display: grid;
  gap: 4px;
  max-width: min(30em, 80vw);
  white-space: normal;
  line-height: 1.5;
}

.arbitration-card {
  margin-bottom: 16px;
  padding: 12px 16px;
  background: var(--container-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
}

.arbitration-card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.arbitration-card-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: bold;
  color: var(--el-text-color-primary);
}

.arbitration-external-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.arbitration-external-row .form-hint {
  margin: 0;
  flex: 1;
}

.tool-config-grid :deep(.el-form-item) {
  margin-bottom: 8px;
  display: flex;
  align-items: center;
}

.tool-config-grid :deep(.el-form-item__label) {
  margin-bottom: 0;
  flex-shrink: 0;
}

.tool-config-grid :deep(.el-form-item__content) {
  margin-left: 0 !important;
  display: flex;
  align-items: center;
}

.arbitration-threshold-grid :deep(.el-form-item) {
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}

.arbitration-threshold-grid :deep(.el-form-item__content) {
  display: block;
  min-width: 0;
}

.arbitration-threshold-grid :deep(.el-slider__input) {
  width: 64px;
  flex: 0 0 64px;
}

.threshold-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  font-size: 13px;
}

.threshold-hint {
  flex-basis: 100%;
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.discovered-tools-box {
  margin-top: 16px;
  background: var(--container-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
}

.box-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-bottom: var(--border-width) solid var(--border-color);
}

.box-title {
  font-size: 13px;
  font-weight: bold;
  color: var(--el-text-color-primary);
}

.box-title-group {
  display: flex;
  align-items: center;
  gap: 12px;
}

.box-search-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  background: var(--el-fill-color-lighter);
  border-bottom: var(--border-width) solid var(--border-color);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.box-actions {
  display: flex;
  align-items: center;
  gap: 16px;
}

.action-item {
  display: flex;
  align-items: center;
  gap: 6px;
}

.box-actions :deep(.form-hint) {
  margin: 0;
  line-height: 1;
}

.tools-list {
  overflow-y: auto;
}

.catalog-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  color: var(--el-text-color-regular);
  background: color-mix(in srgb, var(--el-color-warning) 12%, transparent);
  border-bottom: var(--border-width) solid var(--border-color);
  font-size: 12px;
}
.catalog-notice--bindings {
  display: grid;
  gap: 6px;
}
.catalog-notice .alert-actions {
  flex-shrink: 0;
}

.empty-tools {
  padding: 32px;
  display: flex;
  justify-content: center;
}
</style>
