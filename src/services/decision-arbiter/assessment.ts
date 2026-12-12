// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ApprovalAssessment } from "./types";

/** Closed categories are shared by JEV choices, LLM JSON and historical display. */
export const APPROVAL_ASSESSMENT_LABELS = {
  evidence: {
    sufficient: "依据充分",
    missing_goal: "缺少当前任务目标",
    missing_scope: "缺少操作对象或授权范围",
    missing_effects: "无法确认操作的实际影响",
    conflicting_instructions: "用户指令存在未解冲突",
  },
  taskRelation: {
    direct: "直接完成用户任务",
    intermediate: "属于合理中间步骤",
    unrelated: "偏离当前任务",
    unclear: "任务关系待确认",
  },
  scope: {
    within_scope: "作用范围符合授权",
    exceeds_scope: "作用范围超出授权",
    unclear: "授权范围待确认",
  },
} satisfies {
  [K in keyof ApprovalAssessment]: Record<ApprovalAssessment[K], string>;
};

export function parseApprovalAssessment(
  value: unknown
): ApprovalAssessment | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const data = value as Record<string, unknown>;
  const keys = Object.keys(APPROVAL_ASSESSMENT_LABELS) as Array<
    keyof ApprovalAssessment
  >;
  if (
    Object.keys(data).length !== keys.length ||
    keys.some(
      (key) =>
        typeof data[key] !== "string" ||
        !Object.prototype.hasOwnProperty.call(
          APPROVAL_ASSESSMENT_LABELS[key],
          data[key]
        )
    )
  )
    return;
  return data as unknown as ApprovalAssessment;
}

export function approvalAssessmentIssue(
  assessment: ApprovalAssessment
): string | undefined {
  if (assessment.evidence !== "sufficient")
    return `判断依据不足：${APPROVAL_ASSESSMENT_LABELS.evidence[assessment.evidence]}，需人工确认`;
  const unclear = [];
  if (assessment.taskRelation === "unclear") unclear.push("任务关系");
  if (assessment.scope === "unclear") unclear.push("授权范围");
  if (unclear.length) return `${unclear.join("和")}待确认，无法自动裁决`;
  if (assessment.taskRelation === "unrelated")
    return "操作偏离当前任务，需人工确认";
  if (assessment.scope === "exceeds_scope")
    return "作用范围超出用户授权，需人工确认";
}
