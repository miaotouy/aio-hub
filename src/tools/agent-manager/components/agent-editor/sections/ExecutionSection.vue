<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { InfoFilled } from "@element-plus/icons-vue";
import ToolApprovalModeSelect from "@/tools/tool-calling/components/ToolApprovalModeSelect.vue";
import DecisionPlayground from "@/tools/tool-calling/components/DecisionPlayground.vue";
import ApprovalSettingsDialog from "@/tools/tool-calling/components/ApprovalSettingsDialog.vue";
import { useDecisionChannelSettings } from "@/services/decision-arbiter/channelConfig";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import { DEFAULT_DECISION_ARBITRATION_CONFIG } from "@/services/decision-arbiter/types";
import { useAgentToolConfig } from "../useAgentToolConfig";
const { editForm, ensureConfig } = useAgentToolConfig();
const approvalDialogVisible = ref(false);
const policy = ref<HTMLDetailsElement>();
const playground = ref<HTMLDetailsElement>();
const showPlayground = ref(false);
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

function revealSetting(id: string) {
  if (id !== "execution.policy" && id !== "execution.playground") return;
  if (policy.value) policy.value.open = true;
  if (id === "execution.playground" && playground.value) {
    playground.value.open = true;
    showPlayground.value = true;
    return id;
  }
  return "execution.policy";
}
defineExpose({ revealSetting });
</script>
<template>
  <section class="execution-section">
    <header>
      <h2>审批与限制</h2>
      <div data-setting-id="execution.mode" class="control">
        审批模式
        <ToolApprovalModeSelect
          :config="editForm.toolCallConfig"
          @change="changeApprovalMode"
        />
      </div>
      <div class="control" data-setting-id="decisionArbitration">
        AI 自动审批
        <el-switch
          v-model="arbitrationEnabled"
          aria-label="启用当前智能体 AI 审批"
        />
        <span
          v-if="
            arbitrationEnabled &&
            (editForm.toolCallConfig.mode !== 'auto' ||
              editForm.toolCallConfig.approveAll)
          "
          class="muted"
          >暂未参与</span
        >
      </div>
    </header>
    <div class="arbitration-card">
      <el-button
        link
        type="primary"
        data-setting-id="approvalModel"
        data-testid="open-approval-settings"
        @click="approvalDialogVisible = true"
      >
        审批模型（全局） ·
        {{
          approvalChannel.profileId
            ? (usesJevArbitration ? "JEV" : "LLM") +
              " · " +
              approvalChannel.model
            : "尚未配置"
        }}
      </el-button>
      <p class="form-hint">
        选择「规则自动」后，AI 可审核仍需确认的调用。策略与阈值随当前角色保存。
      </p>
      <details ref="policy">
        <summary>审批策略与阈值</summary>
        <el-form
          data-setting-id="execution.policy"
          label-position="top"
          size="small"
        >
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
        <details
          v-if="usesJevArbitration"
          ref="playground"
          @toggle="showPlayground = !!playground?.open"
          data-setting-id="execution.playground"
        >
          <summary>审批策略试验</summary>
          <DecisionPlayground
            v-if="showPlayground"
            :config="playgroundConfig"
            :channel="approvalChannel"
          />
        </details>
      </details>
    </div>

    <section class="limits">
      <h3>执行限制</h3>
      <div class="limit-fields">
        <el-form-item
          label-position="top"
          data-setting-id="execution.iterations"
          label="最大迭代"
        >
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
                <span>最大迭代（每次回复的工具调用轮数）</span>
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
        <el-form-item
          label-position="top"
          data-setting-id="execution.timeout"
          label="默认超时（毫秒）"
        >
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
                <span>默认超时（毫秒）</span>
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

        <el-form-item
          label-position="top"
          data-setting-id="execution.rate"
          label="请求最小间隔（秒）"
        >
          <el-input-number
            aria-label="请求最小间隔（秒）"
            v-model="editForm.toolCallConfig.rateLimitInterval"
            :min="0"
            :max="30"
            size="small"
          />
          <span class="muted">0 表示不限速</span>
        </el-form-item>
        <el-form-item
          label-position="top"
          data-setting-id="execution.rateEnabled"
          label="间隔起算点"
        >
          <el-radio-group
            v-model="editForm.toolCallConfig.rateLimitEnabled"
            aria-label="间隔起算点"
            size="small"
          >
            <el-radio-button :value="false">请求开始</el-radio-button>
            <el-radio-button :value="true">流结束</el-radio-button>
          </el-radio-group>
        </el-form-item>
      </div>
    </section>
    <ApprovalSettingsDialog v-model="approvalDialogVisible" />
  </section>
</template>
<style scoped>
summary {
  cursor: pointer;
  font-weight: 500;
  padding: 10px 0;
  border-top: 1px solid var(--border-color);
}
.execution-section {
  font-size: 14px;
}
header,
.control {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 18px;
}
.control {
  gap: 8px;
}
h2,
h3 {
  margin: 0 auto 0 0;
  font-size: 17px;
  font-weight: 600;
}
h3 {
  font-size: 15px;
  margin-bottom: 14px;
}
.muted {
  font-size: 12px;
  color: var(--text-color-secondary);
}
.limit-fields {
  display: grid;
  grid-template-columns: repeat(
    auto-fit,
    minmax(min(100%, max(254px, 40%)), 1fr)
  );
  gap: 14px 20px;
}
.limit-fields :deep(.el-form-item) {
  margin: 0;
}
.limit-fields :deep(.el-form-item__content) {
  gap: 8px;
}
.limit-fields :deep(.el-form-item__label) {
  font-size: 13px;
}
.arbitration-card > .el-button {
  max-width: 100%;
  height: auto;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: left;
}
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

.arbitration-card,
.limits {
  margin-top: 16px;
  padding: 12px 16px;
  background: var(--container-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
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
</style>
