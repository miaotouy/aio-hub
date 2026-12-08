import { describe, expect, it } from "vitest";

import { describeArbitration } from "../presentation";
import type { ArbiterAuditInfo } from "../types";

function jevInfo(
  overrides: Partial<NonNullable<ArbiterAuditInfo["arbiter"]>> = {}
): ArbiterAuditInfo {
  return {
    origin: "jev",
    arbiter: {
      action: "approve",
      model: "jev-latest",
      durationMs: 165,
      risk: 0.04,
      intent: 0.92,
      verdict: "approve",
      confidence: 0.95,
      reason: "Jev 自动放行",
      degraded: false,
      ...overrides,
    },
  };
}

describe("describeArbitration 展示判定契约", () => {
  it("preserves the evidence gap, task relation, scope and per-question confidence", () => {
    const record = jevInfo({
      action: "escalate",
      assessment: {
        evidence: "missing_scope",
        taskRelation: "intermediate",
        scope: "unclear",
      },
      assessmentConfidence: { evidence: 0.91, taskRelation: 0.87, scope: 0.79 },
    });
    expect(describeArbitration(record)?.assessmentDetails).toEqual([
      {
        label: "判断依据",
        value: "缺少操作对象或授权范围",
        confidencePercent: 91,
      },
      { label: "任务关系", value: "属于合理中间步骤", confidencePercent: 87 },
      { label: "授权范围", value: "授权范围待确认", confidencePercent: 79 },
    ]);
  });
  it("无审计记录时返回 null", () => {
    expect(describeArbitration(undefined)).toBeNull();
    expect(describeArbitration(null)).toBeNull();
  });

  it("timeout / cancelled 来源不产生放行徽标", () => {
    expect(describeArbitration({ origin: "timeout" })).toBeNull();
    expect(describeArbitration({ origin: "cancelled" })).toBeNull();
  });

  it("人工确认映射为 manual/approve", () => {
    const record = jevInfo({ action: "escalate" });
    record.origin = "manual";
    const p = describeArbitration(record);
    expect(p).toMatchObject({ kind: "manual", action: "approve" });
    expect(p?.riskPercent).toBeNull();
  });

  it("JEV approve 映射为 approve，并带百分比与模型信息", () => {
    const p = describeArbitration(jevInfo());
    expect(p).toMatchObject({
      kind: "jev",
      action: "approve",
      riskPercent: 4,
      intentPercent: 92,
      model: "jev-latest",
      durationMs: 165,
      degraded: false,
    });
  });

  it("JEV deny 映射为 deny", () => {
    const p = describeArbitration(
      jevInfo({ action: "deny", reason: "Jev 风险拦截" })
    );
    expect(p?.action).toBe("deny");
  });

  it("JEV escalate 必须保持 escalate，不得被解释成 approve", () => {
    const p = describeArbitration(
      jevInfo({ action: "escalate", reason: "Jev 建议人工确认" })
    );
    expect(p?.kind).toBe("jev");
    expect(p?.action).toBe("escalate");
    expect(p?.degraded).toBe(false);
  });

  it("渠道降级 escalate 标记 degraded", () => {
    const p = describeArbitration(
      jevInfo({ action: "escalate", degraded: true })
    );
    expect(p).toMatchObject({ action: "escalate", degraded: true });
  });

  it("risk / intent 缺失时百分比为 null（不臆造 0）", () => {
    const p = describeArbitration(jevInfo({ risk: null, intent: null }));
    expect(p?.riskPercent).toBeNull();
    expect(p?.intentPercent).toBeNull();
  });
  it("LLM 审批保留离散风险与裁决动作，概率值保持空", () => {
    const record = jevInfo({
      engine: "llm",
      risk: null,
      intent: null,
      confidence: null,
      action: "escalate",
      llm: {
        action: "escalate",
        riskLevel: "medium",
        matchesUserIntent: false,
        explicitlyAuthorized: false,
        reason: "范围待确认",
      },
    });
    record.origin = "llm";
    expect(describeArbitration(record)).toMatchObject({
      kind: "llm",
      action: "escalate",
      riskPercent: null,
      intentPercent: null,
      riskLabel: "中风险",
    });
  });
});
