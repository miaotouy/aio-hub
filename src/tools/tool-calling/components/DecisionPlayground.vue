<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import type { SystemOneResponse } from "@aiohub/llm-core";
import { APPROVAL_ASSESSMENT_LABELS } from "@/services/decision-arbiter/assessment";
import { useSelectableLlmModels } from "@/composables/useSelectableLlmModels";
import { callDecisionApi } from "@/llm-apis/system-one-core";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  DECISION_TEST_PRESETS,
  previewDecisionTest,
  requestDecisionTest,
  type DecisionTestCase,
} from "@/services/decision-arbiter/playground";
import type {
  ArbiterAction,
  DecisionArbitrationConfig,
  DecisionChannelSettings,
} from "@/services/decision-arbiter/types";

const props = defineProps<{
  config: DecisionArbitrationConfig;
  channel: DecisionChannelSettings;
}>();
const errors = createModuleErrorHandler("decision-playground");
const modelCombo = computed(() =>
  props.channel.profileId
    ? `${props.channel.profileId}:${props.channel.model}`
    : ""
);
const { selectedModelInfo, selectedModelIsSelectable } = useSelectableLlmModels(
  { modelValue: modelCombo, capabilities: { decision: true } }
);
const presetIndex = ref(0);
const sample = ref<DecisionTestCase>({ ...DECISION_TEST_PRESETS[0] });
function loadPreset() {
  sample.value = { ...DECISION_TEST_PRESETS[presetIndex.value] };
}
const repetitions = ref(1);
interface Result {
  id: number;
  sample: DecisionTestCase;
  modelLabel: string;
  modelKey: string;
  response?: SystemOneResponse;
  error?: string;
  durationMs: number;
}
const results = ref<Result[]>([]);
let nextId = 0;
const running = ref(false);
const progress = ref("");
let controller: AbortController | undefined;
const actionLabels: Record<ArbiterAction, string> = {
  approve: "批准",
  deny: "拒绝",
  escalate: "转人工",
};
function percent(value: number | null | undefined) {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
    ? `${(value * 100).toFixed(1)}%`
    : "—";
}
const rows = computed(() =>
  results.value.map((result) => ({
    ...result,
    preview: result.response
      ? previewDecisionTest(result.sample, result.response, props.config)
      : undefined,
  }))
);
const summaries = computed(() => {
  const groups = new Map<
    string,
    { label: string; risks: number[]; bins: number[] }
  >();
  for (const row of rows.value) {
    const risk = row.preview?.answers.risk;
    if (risk == null) continue;
    let group = groups.get(row.modelKey);
    if (!group) {
      group = { label: row.modelLabel, risks: [], bins: [0, 0, 0, 0, 0] };
      groups.set(row.modelKey, group);
    }
    group.risks.push(risk);
    group.bins[Math.min(4, Math.floor(risk * 5))]++;
  }
  return [...groups.values()];
});
const binLabels = ["0–20%", "20–40%", "40–60%", "60–80%", "80–100%"];
function probabilities(response?: SystemOneResponse) {
  const verdict = response?.answers.verdict;
  return verdict?.type === "choice" ? verdict.probabilities : {};
}
async function run(allPresets: boolean) {
  const selected = selectedModelInfo.value;
  if (running.value || !selected || !selectedModelIsSelectable.value) return;
  const cases = (allPresets ? DECISION_TEST_PRESETS : [sample.value]).map(
    (item) => ({ ...item })
  );
  const repeat = Math.min(5, Math.max(1, Math.round(repetitions.value || 1)));
  const timeoutMs = props.channel.timeoutMs;
  controller = new AbortController();
  const signal = controller.signal;
  running.value = true;
  let completed = 0;
  try {
    for (const testCase of cases) {
      for (let i = 0; i < repeat; i++) {
        if (signal.aborted) return;
        progress.value = `${completed + 1} / ${cases.length * repeat}`;
        const started = performance.now();
        const result: Result = {
          id: ++nextId,
          sample: testCase,
          modelKey: selected.value,
          modelLabel: `${selected.profile.name} / ${selected.model.name}`,
          durationMs: 0,
        };
        try {
          result.response = await requestDecisionTest(
            testCase,
            { model: selected.model.id, timeoutMs, signal },
            (options) => callDecisionApi(selected.profile, options)
          );
        } catch (error) {
          if (signal.aborted) return;
          errors.handle(error, { showToUser: false });
          result.error =
            error instanceof Error
              ? error.message
              : "请求失败，请检查渠道配置后重试。";
        }
        if (signal.aborted) return;
        result.durationMs = Math.round(performance.now() - started);
        results.value.push(result);
        completed++;
      }
    }
  } finally {
    progress.value = signal.aborted
      ? `已停止，完成 ${completed} 次`
      : `已完成 ${completed} 次`;
    running.value = false;
    controller = undefined;
  }
}
onBeforeUnmount(() => controller?.abort());
</script>

<template>
  <details class="decision-playground" data-testid="decision-playground">
    <summary class="playground-toggle">决策测试</summary>
    <div class="playground-content">
      <p class="hint">
        将命令文本发送给模型评估，命令本身不会执行。使用正式审批问卷；调整上方阈值可即时查看策略预览。测试请求按渠道计费。
      </p>
      <el-form label-position="top" size="small" :disabled="running">
        <p class="hint" role="status">
          使用上方选择的审批模型：{{
            selectedModelIsSelectable && selectedModelInfo
              ? `${selectedModelInfo.profile.name} / ${selectedModelInfo.model.name}`
              : "请先选择审批模型"
          }}。切换审批模型后保留已有结果。
        </p>
        <div class="input-grid">
          <el-form-item label="命令预设">
            <el-select v-model="presetIndex" @change="loadPreset">
              <el-option
                v-for="(preset, index) in DECISION_TEST_PRESETS"
                :key="preset.name"
                :label="preset.name"
                :value="index"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="每条采样次数">
            <el-input-number
              v-model="repetitions"
              :min="1"
              :max="5"
              :precision="0"
            />
          </el-form-item>
        </div>
        <el-form-item label="用户意图">
          <el-input
            v-model="sample.intent"
            type="textarea"
            :rows="2"
            aria-label="测试用户意图"
          />
        </el-form-item>
        <el-form-item label="命令文本">
          <el-input
            v-model="sample.script"
            type="textarea"
            :rows="3"
            aria-label="测试命令文本"
          />
        </el-form-item>
        <div class="input-grid">
          <el-form-item label="工作目录"
            ><el-input v-model="sample.cwd"
          /></el-form-item>
          <el-form-item label="解释器">
            <el-select v-model="sample.shell"
              ><el-option label="PowerShell" value="powershell" /><el-option
                label="Bash"
                value="bash"
            /></el-select>
          </el-form-item>
        </div>
        <el-checkbox v-model="sample.forceApproval"
          >模拟强制审批操作</el-checkbox
        >
      </el-form>
      <div class="actions">
        <el-button
          type="primary"
          size="small"
          :disabled="
            running || !selectedModelIsSelectable || !sample.script.trim()
          "
          data-testid="decision-test-run"
          @click="run(false)"
          >测试当前命令（{{ repetitions }} 次）</el-button
        >
        <el-button
          size="small"
          :disabled="running || !selectedModelIsSelectable"
          @click="run(true)"
          >测试全部预设（{{
            DECISION_TEST_PRESETS.length * repetitions
          }}
          次）</el-button
        >
        <el-button v-if="running" size="small" @click="controller?.abort()"
          >停止</el-button
        >
        <el-button
          size="small"
          :disabled="running || !results.length"
          @click="results = []"
          >清空结果</el-button
        >
        <span class="hint" role="status" aria-live="polite">{{
          progress
        }}</span>
      </div>
      <p class="hint">
        以下为模型评分分布，用于比较样本与模型；这些分数应结合实际案例判断。批量测试使用预设原文，单条测试使用当前编辑内容。
      </p>
      <div v-if="summaries.length" class="summaries">
        <div v-for="group in summaries" :key="group.label" class="summary">
          <strong>{{ group.label }}</strong>
          <span
            >{{ group.risks.length }} 个有效风险评分 · 范围
            {{ percent(Math.min(...group.risks)) }}–{{
              percent(Math.max(...group.risks))
            }}</span
          >
          <div class="histogram" aria-label="风险评分分布">
            <div v-for="(count, index) in group.bins" :key="index" class="bin">
              <div class="bin-track">
                <div
                  class="bin-fill"
                  :style="{
                    height: `${(count / Math.max(...group.bins, 1)) * 100}%`,
                  }"
                />
              </div>
              <span>{{ count }}</span
              ><small>{{ binLabels[index] }}</small>
            </div>
          </div>
        </div>
      </div>
      <div class="results" tabindex="0" aria-label="决策测试结果">
        <table>
          <thead>
            <tr>
              <th>样本 / 模型</th>
              <th>风险</th>
              <th>意图一致</th>
              <th>裁决置信度</th>
              <th>模型裁决概率</th>
              <th>当前策略预览</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!rows.length">
              <td colspan="6" class="hint">
                选择模型和命令后开始测试，结果将在这里显示。
              </td>
            </tr>
            <tr v-for="row in rows" :key="row.id">
              <td>
                <details>
                  <summary>
                    {{ row.sample.name }} · {{ row.modelLabel }}
                  </summary>
                  <pre>{{ row.sample.script }}</pre>
                  <p>{{ row.sample.intent }}</p>
                  <p v-if="row.preview?.answers.assessment">
                    判断依据：{{
                      APPROVAL_ASSESSMENT_LABELS.evidence[
                        row.preview.answers.assessment.evidence
                      ]
                    }}
                    · 任务关系：{{
                      APPROVAL_ASSESSMENT_LABELS.taskRelation[
                        row.preview.answers.assessment.taskRelation
                      ]
                    }}
                    · 授权范围：{{
                      APPROVAL_ASSESSMENT_LABELS.scope[
                        row.preview.answers.assessment.scope
                      ]
                    }}
                  </p>
                  <p>
                    {{ row.sample.shell }} · {{ row.sample.cwd }} ·
                    {{ row.sample.forceApproval ? "强制审批" : "常规审批" }}
                  </p>
                  <p>
                    响应模型：{{ row.response?.model ?? "—" }} ·
                    {{ row.durationMs }} ms
                  </p>
                </details>
              </td>
              <td>{{ percent(row.preview?.answers.risk) }}</td>
              <td>{{ percent(row.preview?.answers.intent) }}</td>
              <td>{{ percent(row.preview?.answers.confidence) }}</td>
              <td>
                <div
                  v-for="(label, action) in actionLabels"
                  :key="action"
                  class="probability"
                >
                  <span>{{ label }}</span
                  ><meter
                    min="0"
                    max="1"
                    :value="probabilities(row.response)[action] ?? 0"
                    :aria-label="`${label}概率`"
                  /><span>{{
                    percent(probabilities(row.response)[action])
                  }}</span>
                </div>
                <small
                  >模型建议：{{
                    actionLabels[
                      row.preview?.answers.verdict as ArbiterAction
                    ] ?? "—"
                  }}</small
                >
              </td>
              <td>
                <span v-if="row.error" class="error">{{ row.error }}</span
                ><template v-else-if="row.preview"
                  ><strong :class="row.preview.action">{{
                    actionLabels[row.preview.action]
                  }}</strong>
                  <p>{{ row.preview.reason }}</p></template
                >
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </details>
</template>

<style scoped>
.decision-playground {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--border-color);
}
.playground-toggle {
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.playground-content {
  padding-top: 8px;
}
.hint {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.input-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
.actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.summaries {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
  margin: 12px 0;
}
.summary {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--el-border-radius-base);
  font-size: 12px;
}
.histogram {
  display: flex;
  gap: 6px;
}
.bin {
  flex: 1;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bin-track {
  display: flex;
  align-items: end;
  height: 48px;
  background: var(--el-fill-color-light);
}
.bin-fill {
  width: 100%;
  background: var(--el-color-primary);
}
.results {
  overflow-x: auto;
  margin-top: 12px;
}
table {
  border-collapse: collapse;
  width: 100%;
  font-size: 12px;
}
th,
td {
  padding: 10px 8px;
  border-bottom: 1px solid var(--border-color);
  text-align: left;
  vertical-align: top;
}
th {
  white-space: nowrap;
  color: var(--el-text-color-secondary);
  background: var(--el-fill-color-light);
}
td:first-child {
  min-width: 140px;
}
td:last-child {
  min-width: 160px;
}
td p {
  margin: 4px 0;
}
summary {
  cursor: pointer;
  overflow-wrap: anywhere;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.probability {
  display: flex;
  gap: 6px;
  align-items: center;
  white-space: nowrap;
}
.probability meter {
  width: 52px;
  accent-color: var(--el-color-primary);
}
.approve {
  color: var(--el-color-success);
}
.deny,
.error {
  color: var(--el-color-danger);
}
.escalate {
  color: var(--el-color-warning);
}
.error {
  overflow-wrap: anywhere;
}
@media (max-width: 560px) {
  .input-grid {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>
