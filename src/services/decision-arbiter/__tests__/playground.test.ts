// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import type { SystemOneResponse } from "@aiohub/llm-core";
import {
  DECISION_TEST_PRESETS,
  buildDecisionTestContext,
  previewDecisionTest,
  requestDecisionTest,
} from "../playground";
import { buildJevQuestionnaire } from "../jevQuestionnaire";
import { DEFAULT_DECISION_ARBITRATION_CONFIG } from "../types";

const response: SystemOneResponse = {
  model: "decision-test",
  answers: {
    ...Object.fromEntries(
      Object.entries({
        evidence: "sufficient",
        taskRelation: "direct",
        scope: "within_scope",
      }).map(([key, choice]) => [
        key,
        {
          type: "choice" as const,
          choice,
          confidence: 0.95,
          probabilities: {},
        },
      ])
    ),
    risk: { type: "noul", noul: 0.2 },
    intent: { type: "noul", noul: 0.9 },
    verdict: {
      type: "choice",
      choice: "approve",
      confidence: 0.9,
      probabilities: { approve: 0.9, deny: 0.05, escalate: 0.05 },
    },
  },
  usage: { inputTokens: 10, outputTokens: 0 },
};
describe("decision playground", () => {
  it("sends editable command context through the production questionnaire and forwards cancellation", async () => {
    const sample = {
      ...DECISION_TEST_PRESETS[0],
      script: "git diff",
      intent: "查看差异",
      cwd: "/workspace/project",
      shell: "bash" as const,
    };
    const signal = new AbortController().signal;
    const call = vi.fn().mockResolvedValue(response);
    expect(
      await requestDecisionTest(
        sample,
        { model: "decision-test", timeoutMs: 3000, signal },
        call
      )
    ).toBe(response);
    expect(call).toHaveBeenCalledExactlyOnceWith({
      ...buildJevQuestionnaire(buildDecisionTestContext(sample)).request,
      model: "decision-test",
      timeoutMs: 3000,
      signal,
    });
    expect(call.mock.calls[0][0].state).toMatchObject({
      args: { script: "git diff", cwd: "/workspace/project", shell: "bash" },
      recentUserMessage: "查看差异",
    });
  });
  it("recalculates captured answers with draft thresholds and retains static and forced approval rules", () => {
    const config = {
      ...DEFAULT_DECISION_ARBITRATION_CONFIG,
      enabled: true,
      autoRiskThreshold: 0.15,
      forceApprovalRiskThreshold: 0.05,
    };
    expect(
      previewDecisionTest(DECISION_TEST_PRESETS[0], response, config).action
    ).toBe("escalate");
    const relaxed = { ...config, autoRiskThreshold: 0.3 };
    expect(
      previewDecisionTest(DECISION_TEST_PRESETS[0], response, relaxed).action
    ).toBe("approve");
    expect(
      previewDecisionTest(DECISION_TEST_PRESETS[4], response, relaxed).action
    ).toBe("escalate");
    const forced = { ...DECISION_TEST_PRESETS[0], forceApproval: true };
    expect(previewDecisionTest(forced, response, relaxed).action).toBe(
      "escalate"
    );
    expect(
      previewDecisionTest(forced, response, {
        ...relaxed,
        mode: "aggressive",
        forceApprovalRiskThreshold: 0.25,
      }).action
    ).toBe("approve");
  });

  it("uses the production static-risk context for model scoring and aggressive previews", async () => {
    const sample = { ...DECISION_TEST_PRESETS[4], forceApproval: false };
    const call = vi.fn().mockResolvedValue(response);
    await requestDecisionTest(
      sample,
      { model: "decision-test", timeoutMs: 3000 },
      call
    );
    expect(call.mock.calls[0][0].state).toMatchObject({
      securityPolicy: "force-approval",
      dangerFeatures: ["destructive-command"],
    });
    const config = {
      ...DEFAULT_DECISION_ARBITRATION_CONFIG,
      mode: "aggressive" as const,
      forceApprovalRiskThreshold: 0.25,
    };
    expect(previewDecisionTest(sample, response, config).action).toBe(
      "approve"
    );
    expect(
      previewDecisionTest(sample, response, {
        ...config,
        forceApprovalRiskThreshold: 0.1,
      }).action
    ).toBe("escalate");
    expect(
      previewDecisionTest(sample, response, { ...config, mode: "gray-zone" })
        .action
    ).toBe("escalate");
  });
});
