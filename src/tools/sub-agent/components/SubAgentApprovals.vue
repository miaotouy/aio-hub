<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import type {
  BackgroundTaskApprovalRecord,
  BackgroundTaskSnapshot,
} from "@/services/background-tasks/types";
import CanvasCandidateDiff from "@/tools/web-canvas/components/CanvasCandidateDiff.vue";
import { describeArbitration } from "@/services/decision-arbiter";
import { useSubAgentApprovals } from "../composables/useSubAgentApprovals";
const props = defineProps<{
  task: BackgroundTaskSnapshot;
  pendingOnly?: boolean;
}>();
const {
  approvals,
  history: settledApprovals,
  error: approvalError,
  busy: approvalBusy,
  refresh: refreshApprovals,
  resolve: resolveApproval,
} = useSubAgentApprovals(
  computed(() => props.task?.taskId),
  computed(() => props.task?.approvals)
);
const pendingApprovals = computed(() =>
  approvals.value.filter((item) => item.approval.status === "pending")
);

const APPROVAL_ORIGIN_LABELS: Record<string, string> = {
  rule: "规则自动放行",
  jev: "JEV 仲裁",
  llm: "LLM 自动审批",
  manual: "人工确认",
  timeout: "审批超时",
  cancelled: "已取消",
};

function approvalOriginLabel(origin: string): string {
  return APPROVAL_ORIGIN_LABELS[origin] ?? origin;
}

function approvalActionLabel(action: string): string {
  return (
    (
      { approve: "批准", deny: "拒绝", escalate: "建议人工确认" } as Record<
        string,
        string
      >
    )[action] ?? action
  );
}

function approvalRiskText(record: BackgroundTaskApprovalRecord): string {
  if (record.riskLevel)
    return { low: "低风险", medium: "中风险", high: "高风险" }[
      record.riskLevel
    ];
  if (record.risk === null || record.risk === undefined) return "";
  return `风险 ${Math.round(Math.min(1, Math.max(0, record.risk)) * 100)}%`;
}

const pendingApprovalViews = computed(() =>
  pendingApprovals.value.map((item) => {
    const audit = item.approval.audit;
    // Manual escalation keeps its model evidence alongside the final human origin.
    const arbiter = describeArbitration(
      audit?.arbiter
        ? { ...audit, origin: audit.arbiter.engine === "llm" ? "llm" : "jev" }
        : audit
    );
    return {
      ...item,
      id: item.approval.id,
      argsText: JSON.stringify(
        item.approval.kind === "tool" &&
          item.approval.details.args !== undefined
          ? item.approval.details.args
          : item.approval.details,
        null,
        2
      ),
      arbiter:
        arbiter?.kind === "jev" || arbiter?.kind === "llm" ? arbiter : null,
    };
  })
);
</script>
<template>
  <!-- 工具审批：逐项批准 / 拒绝与仲裁记录 -->
  <section
    v-if="
      approvalError ||
      pendingApprovals.length > 0 ||
      (!pendingOnly && settledApprovals.length > 0)
    "
    class="detail-section"
    :class="{ compact: pendingOnly }"
  >
    <h4 class="detail-section-title">
      工具审批
      <span v-if="pendingApprovals.length > 0" class="detail-section-hint">
        {{ pendingApprovals.length }} 项待处理
      </span>
    </h4>

    <div v-if="approvalError" class="approval-item-error" role="alert">
      {{ approvalError }}
      <button type="button" @click="refreshApprovals">重试</button>
    </div>
    <div
      v-for="item in pendingApprovalViews"
      :key="item.id"
      class="approval-item"
      data-testid="task-pending-approval"
    >
      <div class="approval-item-main">
        <div class="approval-item-head">
          <span class="approval-item-tool">
            {{ item.approval.title }}
          </span>
          <span
            v-if="item.approval.phase === 'arbitrating'"
            class="approval-item-desc"
            >正在审核…</span
          >
        </div>
        <CanvasCandidateDiff
          v-if="
            item.approval.details.type === 'canvasFileEdit' &&
            typeof item.approval.details.candidateId === 'string'
          "
          :candidate-id="item.approval.details.candidateId"
        />
        <pre v-else-if="item.argsText" class="approval-item-args">{{
          item.argsText
        }}</pre>
        <div
          v-if="item.arbiter"
          class="approval-item-jev"
          :class="{ 'is-degraded': item.arbiter.degraded }"
          :data-testid="
            item.arbiter.kind === 'llm'
              ? 'task-approval-llm'
              : 'task-approval-jev'
          "
        >
          <span class="approval-item-jev-dot" />
          <template v-if="item.arbiter.degraded">
            {{
              item.arbiter.kind === "llm"
                ? "LLM 审核暂不可用 · 需人工确认"
                : "Jev 离线 · 安全兜底"
            }}
          </template>
          <template v-else>
            {{ item.arbiter.kind === "llm" ? "LLM" : "Jev" }} 建议人工确认
            <template v-if="item.arbiter.riskLabel">
              · {{ item.arbiter.riskLabel }}</template
            >
            <template v-if="item.arbiter.riskPercent != null">
              · 风险 {{ item.arbiter.riskPercent }}%
            </template>
            <template v-if="item.arbiter.intentPercent != null">
              · 意图 {{ item.arbiter.intentPercent }}%
            </template>
          </template>
        </div>
        <div v-if="item.arbiter?.reason" class="approval-item-jev-reason">
          {{ item.arbiter.reason }}
        </div>
      </div>
      <div
        v-if="item.approval.phase !== 'arbitrating'"
        class="approval-item-actions"
      >
        <button
          type="button"
          class="approval-approve"
          data-testid="task-approval-approve"
          :disabled="approvalBusy.has(item.id)"
          @click="resolveApproval(item, 'approve')"
        >
          允许
        </button>
        <button
          type="button"
          class="approval-reject"
          data-testid="task-approval-reject"
          :disabled="approvalBusy.has(item.id)"
          @click="resolveApproval(item, 'deny')"
        >
          拒绝
        </button>
      </div>
    </div>

    <ul
      v-if="!pendingOnly && settledApprovals.length > 0"
      class="approval-history"
    >
      <li
        v-for="record in settledApprovals"
        :key="record.requestId"
        class="approval-history-item"
        data-testid="task-approval-record"
      >
        <span
          class="approval-history-dot"
          :class="
            record.decision === 'approved' ? 'is-approved' : 'is-rejected'
          "
        />
        <span class="approval-history-tool">
          {{ record.toolName || record.methodName }}
        </span>
        <span class="approval-history-origin">
          {{ approvalOriginLabel(record.origin) }}
        </span>
        <span
          v-if="record.arbiterAction || record.jevAction"
          class="approval-history-jev"
        >
          {{ record.arbiterEngine === "llm" ? "LLM" : "JEV" }}
          {{
            approvalActionLabel(record.arbiterAction || record.jevAction || "")
          }}
        </span>
        <span v-if="approvalRiskText(record)" class="approval-history-risk">
          {{ approvalRiskText(record) }}
        </span>
      </li>
    </ul>
  </section>
</template>
<style scoped>
/* ---------- 分区 ---------- */
.detail-section {
  margin-top: 18px;
}

.detail-section-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-color);
}

.detail-section-hint {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-color-light);
}

/* ---------- 工具审批 ---------- */
.approval-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 6px;
  border: var(--border-width) solid
    color-mix(in srgb, var(--warning-color) 50%, var(--border-color));
  background-color: color-mix(in srgb, var(--warning-color) 8%, var(--card-bg));
}

.approval-item + .approval-item {
  margin-top: 6px;
}

.approval-item-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.approval-item-tool {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.approval-item-desc {
  font-size: 11px;
  color: var(--text-color-light);
  font-family: var(--font-mono, monospace);
}

.approval-item-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
}

.approval-item-error {
  font-size: 11px;
  color: var(--danger-color);
  word-break: break-word;
}

.approval-item-args {
  font-size: 11px;
  color: var(--text-color-light);
  font-family: var(--font-mono, monospace);
  margin: 0;
  max-height: 160px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.approval-item-jev {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: fit-content;
  max-width: 100%;
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--warning-color);
  background-color: color-mix(in srgb, var(--warning-color) 14%, transparent);
}

.approval-item-jev.is-degraded {
  color: var(--info-color);
  background-color: color-mix(in srgb, var(--info-color) 14%, transparent);
}

.approval-item-jev-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: currentColor;
  flex-shrink: 0;
}

.approval-item-jev-reason {
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-color-light);
  word-break: break-word;
}

.approval-item-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.approval-approve,
.approval-reject {
  padding: 4px 12px;
  border-radius: 6px;
  font-size: 12px;
  cursor: pointer;
  border: 1px solid transparent;
}

.approval-approve {
  color: var(--success-color);
  background-color: color-mix(in srgb, var(--success-color) 10%, transparent);
  border-color: var(--success-color);
}

.approval-approve:hover {
  background-color: color-mix(in srgb, var(--success-color) 20%, transparent);
}

.approval-reject {
  color: var(--danger-color);
  background-color: color-mix(in srgb, var(--danger-color) 10%, transparent);
  border-color: var(--danger-color);
}

.approval-reject:hover {
  background-color: color-mix(in srgb, var(--danger-color) 20%, transparent);
}

.approval-history {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.approval-history-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 4px;
  font-size: 12px;
  color: var(--text-color-light);
}

.approval-history-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background-color: var(--info-color);
}

.approval-history-dot.is-approved {
  background-color: var(--success-color);
}

.approval-history-dot.is-rejected {
  background-color: var(--danger-color);
}

.approval-history-tool {
  color: var(--text-color);
  font-weight: 500;
}

.approval-history-jev,
.approval-history-risk {
  font-variant-numeric: tabular-nums;
}

.detail-section.compact {
  flex: none;
  margin: 0;
  max-height: 36%;
  overflow: auto;
  padding: 8px 12px;
  border-bottom: var(--border-width) solid var(--border-color);
}
.compact .approval-item {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
}
.compact .approval-item-actions {
  justify-content: flex-end;
}
</style>
