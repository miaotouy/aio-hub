<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { InfoFilled } from "@element-plus/icons-vue";
import type { ChatToolFormatMode } from "@/shared/chat/tool-delivery";
import ToolApprovalModeSelect from "@/tools/tool-calling/components/ToolApprovalModeSelect.vue";
import ParallelExecutionLabel from "@/tools/tool-calling/components/ParallelExecutionLabel.vue";
import DecisionPlayground from "@/tools/tool-calling/components/DecisionPlayground.vue";
import ApprovalSettingsDialog from "@/tools/tool-calling/components/ApprovalSettingsDialog.vue";
import { useDecisionChannelSettings } from "@/services/decision-arbiter/channelConfig";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import { DEFAULT_DECISION_ARBITRATION_CONFIG } from "@/services/decision-arbiter/types";
import { useAgentToolConfig } from "../useAgentToolConfig";
import { useAgentEditorNavigation } from "../navigation";
const { editForm, ensureConfig } = useAgentToolConfig();
const { navigateTo } = useAgentEditorNavigation();
const approvalDialogVisible = ref(false);
const policySections = ref<string[]>([]);
const playgroundSections = ref<string[]>([]);
const approvalChannel = useDecisionChannelSettings();
const usesJevArbitration = computed(
  () => approvalChannel.value.engine !== "llm"
);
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

function changeApprovalMode(value: {
  mode: "auto" | "manual";
  approveAll: boolean;
}) {
  Object.assign(editForm.toolCallConfig, value);
}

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
      editForm.toolCallConfig.decisionArbitration = {
        ...playgroundConfig.value,
        [key]: Math.min(maxPercent, Math.max(0, val)) / 100,
      };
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
    editForm.toolCallConfig.decisionArbitration = {
      ...playgroundConfig.value,
      mode: val,
    };
  },
});

const autoApproveExternal = computed<boolean>({
  get: () =>
    editForm.toolCallConfig.decisionArbitration?.autoApproveExternalSources ??
    false,
  set: (val: boolean) => {
    ensureConfig();
    editForm.toolCallConfig.decisionArbitration = {
      ...playgroundConfig.value,
      autoApproveExternalSources: val,
    };
  },
});
</script>
<template>
  <div class="execution-section">
    <div class="execution-status">
      <span
        >工具调用{{
          editForm.toolCallConfig.enabled ? "已启用" : "已关闭"
        }}</span
      ><el-button
        link
        type="primary"
        @click="navigateTo({ sectionId: 'abilities.tools' })"
        >工具与方法</el-button
      >
    </div>
    <div class="tool-config-grid">
      <el-form-item data-setting-id="execution.mode" label="审批模式">
        <ToolApprovalModeSelect
          :config="editForm.toolCallConfig"
          @change="changeApprovalMode"
        />
      </el-form-item>
      <el-form-item data-setting-id="toolDeliveryMode" label="工具投递">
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

      <el-form-item data-setting-id="execution.semanticSearch" label="合并搜索">
        <el-tooltip
          content="使用原生函数时，网页和资料库共用搜索入口，支持按库名查找。自定义过说明的方法保留独立入口。"
          placement="top"
          :show-after="300"
        >
          <el-switch
            v-model="editForm.toolCallConfig.semanticSearch"
            aria-label="合并搜索"
          />
        </el-tooltip>
      </el-form-item>

      <el-form-item
        data-setting-id="execution.nativeOrchestration"
        label="JS 工具编排"
      >
        <el-tooltip
          content="使用模型原生投递且有可用的 AIO 原生方法时，可在隔离的 JavaScript 环境中串联已加载工具。每项调用独立检查权限和审批。"
          placement="top"
          :show-after="300"
        >
          <el-switch
            v-model="editForm.toolCallConfig.nativeOrchestration"
            aria-label="工具编排"
          />
        </el-tooltip>
      </el-form-item>
      <el-form-item data-setting-id="execution.parallel" label="并行执行">
        <template #label><ParallelExecutionLabel /></template>
        <el-switch
          aria-label="并行执行工具调用"
          v-model="editForm.toolCallConfig.parallelExecution"
        />
      </el-form-item>
      <el-form-item data-setting-id="execution.iterations" label="最大迭代">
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
      <el-form-item data-setting-id="execution.timeout" label="默认超时 (ms)">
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
      <el-form-item data-setting-id="execution.rate" label="频率限制 (s)">
        <template #label>
          <el-tooltip
            content="设置 API 请求的最小间隔时间（秒）。设置为 0 可禁用。"
            placement="top"
            :show-after="300"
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
      <el-form-item data-setting-id="execution.rateEnabled" label="结束时限速">
        <template #label>
          <el-tooltip
            content="开启后，在 API 流结束后开始计算速率限制间隔；否则从请求开始时计算。"
            placement="top"
            :show-after="300"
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
    <div class="approval-summary" data-setting-id="approvalModel">
      <div>
        <strong>全局审批模型</strong>
        <p class="form-hint">
          {{
            approvalChannel.profileId
              ? (usesJevArbitration ? "JEV" : "LLM") +
                " · " +
                approvalChannel.model
              : "尚未配置审批模型"
          }}
        </p>
        <p class="form-hint">保存模型设置会影响所有使用 AI 审批的角色。</p>
      </div>
      <el-button
        data-testid="open-approval-settings"
        @click="approvalDialogVisible = true"
        >审批模型设置</el-button
      >
    </div>
    <div class="arbitration-card" data-setting-id="decisionArbitration">
      <div class="arbitration-card-header">
        <strong>AI 自动审批</strong>
        <el-switch
          v-model="arbitrationEnabled"
          aria-label="启用当前智能体 AI 审批"
        />
      </div>
      <p class="form-hint">
        规则自动模式下，待审批调用可先经模型审核。策略与阈值随当前角色保存。
      </p>
      <el-collapse v-model="policySections">
        <el-collapse-item title="审批策略与阈值" name="policy">
          <el-form label-position="top" size="small">
            <el-form-item label="仲裁策略模式">
              <el-radio-group v-model="arbitrationMode">
                <el-radio-button value="gray-zone">
                  保守灰区（推荐）
                </el-radio-button>
                <el-radio-button value="aggressive">激进模式</el-radio-button>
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
            <div class="threshold-header">
              <span>JEV 风险阈值</span>
              <el-button size="small" @click="resetArbitrationThresholds">
                恢复默认阈值
              </el-button>
            </div>
            <p v-if="!usesJevArbitration" class="form-hint">
              当前使用普通 LLM，以下阈值在全局审批模型切换为 JEV 后生效。
            </p>
            <div class="tool-config-grid arbitration-threshold-grid">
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
              <el-form-item label="强制审批放行风险上限 (%)">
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
                  激进模式下，命令、脚本等强制审批操作使用此上限与普通放行上限中较低的值。超出后转人工。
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
                  允许 VCP / 外部协同工具调用自动放行；关闭时外部来源仅提供模型
                  建议，必须人工确认。
                </span>
              </div>
            </el-form-item>
          </el-form>
          <el-collapse v-if="usesJevArbitration" v-model="playgroundSections"
            ><el-collapse-item title="审批策略试验" name="playground"
              ><DecisionPlayground
                v-if="playgroundSections.includes('playground')"
                :config="playgroundConfig"
                :channel="approvalChannel" /></el-collapse-item
          ></el-collapse>
        </el-collapse-item>
      </el-collapse>
    </div>
    <ApprovalSettingsDialog v-model="approvalDialogVisible" />
  </div>
</template>
<style scoped>
.form-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
  line-height: 1.6;
  margin-bottom: 12px;
}

.tool-config-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr));
  gap: 8px 24px;
  margin-bottom: 16px;
  padding: 16px;
  background: var(--container-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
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

.tool-config-grid :deep(.el-select) {
  max-width: 100%;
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

.box-actions :deep(.form-hint) {
  margin: 0;
  line-height: 1;
}
.approval-summary,
.execution-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}
</style>
