// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * 仲裁审计记录的共享展示判定（纯函数，零依赖）。
 *
 * 消息卡片与审批浮窗都读取同一份旁路审计映射，展示判定必须收口在这里，
 * 避免同一 action 在多个 UI 中被解释成互相矛盾的文案
 * （例如把 escalate 误显示为「Jev 自动放行」）。
 *
 * 这里只产出结构化语义，具体文案由各 UI 决定。
 */

import type { ArbiterAction, ArbiterAuditInfo } from "./types";
import { APPROVAL_ASSESSMENT_LABELS } from "./assessment";

type ThresholdOperator = "≤" | "<" | "≥";

interface ApprovalMetric {
  key: "risk" | "intent" | "confidence";
  label: string;
  percent: number;
  prefix?: "<" | ">";
  requirement?: { operator: ThresholdOperator; percent: number; met: boolean };
}

export interface ArbitrationPresentation {
  /** 审计来源：JEV 仲裁或人工确认。 */
  kind: "jev" | "llm" | "manual";
  /** 普通 LLM 的离散风险说明。 */
  riskLabel: string | null;
  /**
   * 裁决动作。escalate 表示 JEV 未通过、建议人工确认，
   * 调用方不得将其当作 approve 渲染。
   */
  action: ArbiterAction;
  /** 是否为渠道降级（fail-closed escalate，JEV 不可用时的安全兜底）。 */
  degraded: boolean;
  /** 风险概率百分比（0~100），无有效值为 null。 */
  riskPercent: number | null;
  /** 意图一致概率百分比（0~100），无有效值为 null。 */
  intentPercent: number | null;
  metrics?: ApprovalMetric[];
  /** 裁决原因。 */
  reason: string | null;
  /** 仲裁模型名（仅 JEV 来源有值）。 */
  model: string | null;
  /** 端到端仲裁耗时 ms（仅 JEV 来源有值）。 */
  durationMs: number | null;
  assessmentDetails?: Array<{
    label: string;
    value: string;
    confidencePercent?: number;
  }>;
}

function toPercent(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  return Math.round(Math.min(1, Math.max(0, value)) * 100);
}

/** 按审核时的原始分数比较。旧记录只展示实测值，避免套用当前智能体配置。 */
function describeMetrics(arbiter: NonNullable<ArbiterAuditInfo["arbiter"]>) {
  const limits = arbiter.thresholds;
  const metrics: ApprovalMetric[] = [];
  function add(
    key: ApprovalMetric["key"],
    label: string,
    operator: ThresholdOperator,
    limit?: number
  ) {
    const score = arbiter[key];
    if (score == null || !Number.isFinite(score)) return;
    const metric: ApprovalMetric = {
      key,
      label,
      percent: Number((score * 100).toFixed(2)),
    };
    if (limit != null && Number.isFinite(limit)) {
      metric.requirement = {
        operator,
        percent: Number((limit * 100).toFixed(2)),
        met:
          operator === "≥"
            ? score >= limit
            : operator === "≤"
              ? score <= limit
              : score < limit,
      };
      // 极接近边界时，避免两边都显示 60% 却标为未达标。
      if (metric.percent === metric.requirement.percent && score !== limit)
        metric.prefix = score < limit ? "<" : ">";
    }
    metrics.push(metric);
  }
  // 达到拒绝线就无法自动通过，即使放行上限设得更高。
  if (limits && limits.denyRiskMin <= limits.riskMax)
    add("risk", "风险评估", "<", limits.denyRiskMin);
  else add("risk", "风险评估", "≤", limits?.riskMax);
  add("intent", "意图一致性", "≥", limits?.intentMin);
  add("confidence", "裁决置信度", "≥", limits?.confidenceMin);
  return metrics;
}

/**
 * 将旁路审计记录解析为展示判定；无有效放行来源时返回 null。
 *
 * 注意：origin 为 timeout / cancelled 时不产生放行徽标，返回 null。
 */
export function describeArbitration(
  info: ArbiterAuditInfo | null | undefined
): ArbitrationPresentation | null {
  if (!info) return null;

  if (info.origin === "manual") {
    return {
      kind: "manual",
      riskLabel: null,
      action: "approve",
      degraded: false,
      riskPercent: null,
      intentPercent: null,
      reason: null,
      model: null,
      durationMs: null,
    };
  }

  if ((info.origin === "jev" || info.origin === "llm") && info.arbiter) {
    const arbiter = info.arbiter;
    return {
      kind: info.origin,
      riskLabel: arbiter.llm
        ? { low: "低风险", medium: "中风险", high: "高风险" }[
            arbiter.llm.riskLevel
          ]
        : null,
      action: arbiter.action,
      degraded: arbiter.degraded === true,
      riskPercent: toPercent(arbiter.risk),
      intentPercent: toPercent(arbiter.intent),
      metrics: info.origin === "jev" ? describeMetrics(arbiter) : undefined,
      reason: arbiter.reason ?? null,
      model: arbiter.model ?? null,
      durationMs:
        arbiter.durationMs === null || arbiter.durationMs === undefined
          ? null
          : arbiter.durationMs,
      ...(arbiter.assessment
        ? {
            assessmentDetails: (
              [
                ["evidence", "判断依据"],
                ["taskRelation", "任务关系"],
                ["scope", "授权范围"],
              ] as const
            ).map(([key, label]) => ({
              label,
              value:
                (APPROVAL_ASSESSMENT_LABELS[key] as Record<string, string>)[
                  arbiter.assessment![key]
                ] ?? "待确认",
              ...(arbiter.assessmentConfidence
                ? {
                    confidencePercent:
                      toPercent(arbiter.assessmentConfidence[key]) ?? undefined,
                  }
                : {}),
            })),
          }
        : {}),
    };
  }

  return null;
}
