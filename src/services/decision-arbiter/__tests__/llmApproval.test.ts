import { describe, expect, it } from "vitest";
import { prepareResultContract } from "../../../llm-apis/text-result";
import type { LlmResponse } from "../../../llm-apis/types";
import type { LlmProfile } from "../../../types/llm-profiles";
import {
  buildLlmApprovalRequest,
  evaluateLlmApproval,
  parseLlmApproval,
} from "../llmApproval";
import {
  DEFAULT_DECISION_ARBITRATION_CONFIG,
  type ArbitrationContext,
  type LlmApprovalAssessment,
} from "../types";

const context: ArbitrationContext = {
  request: {
    requestId: "r",
    toolId: "reader",
    methodName: "read",
    toolName: "读取",
    rawBlock: "",
    args: { path: "input.txt" },
  },
  source: "orchestrator",
  forceApproval: false,
  toolDescription: "读取指定路径的文本文件",
  recentUserMessage: "读取工作目录中的 input.txt",
};
const approved: LlmApprovalAssessment = {
  action: "approve",
  riskLevel: "low",
  matchesUserIntent: true,
  explicitlyAuthorized: true,
  reason: "读取范围符合用户要求",
  assessment: {
    evidence: "sufficient",
    taskRelation: "direct",
    scope: "within_scope",
  },
};
const config = { ...DEFAULT_DECISION_ARBITRATION_CONFIG, enabled: true };

describe("普通 LLM 审批契约", () => {
  it.each([
    { type: "new-api", toolUse: true, mode: "tool" },
    { type: "gemini", toolUse: false, mode: "json_schema" },
    { type: "new-api", toolUse: false, jsonOutput: true, mode: "json_object" },
    { type: "new-api", toolUse: false, mode: undefined },
    { type: "new-api", toolUse: true, upstream: true, mode: undefined },
  ] as const)("按最终渠道能力提交审批结果：$type / $mode", (entry) => {
    const model = {
      id: "reviewer",
      name: "审核模型",
      capabilities: {
        toolUse: entry.toolUse,
        jsonOutput: "jsonOutput" in entry && entry.jsonOutput,
      },
    };
    const profile: Pick<LlmProfile, "type" | "toolHandling"> = {
      type: entry.type,
      ...("upstream" in entry
        ? {
            toolHandling: {
              callConsumer: "upstream" as const,
              upstreamProtocol: "provider-native" as const,
            },
          }
        : {}),
    };
    const prepared = prepareResultContract(
      buildLlmApprovalRequest(context, "profile", model),
      profile,
      model
    );
    let response: LlmResponse = { content: JSON.stringify(approved) };
    if (entry.mode === "tool") {
      expect(prepared.request.toolChoice).toEqual({
        type: "function",
        function: { name: "submit_tool_approval" },
      });
      expect(prepared.request.parallelToolCalls).toBe(false);
      expect(prepared.request.tools?.[0].function.parameters).toMatchObject({
        additionalProperties: false,
        required: Object.keys(approved),
        properties: {
          action: { enum: ["approve", "deny", "escalate"] },
          riskLevel: { enum: ["low", "medium", "high"] },
          matchesUserIntent: { type: "boolean" },
          explicitlyAuthorized: { type: "boolean" },
        },
      });
      response = {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [
          {
            id: "assessment",
            type: "function",
            function: {
              name: "submit_tool_approval",
              arguments: response.content,
            },
          },
        ],
      };
    } else {
      expect(prepared.request.responseFormat?.type).toBe(entry.mode);
      if (entry.mode === "json_schema") {
        expect(prepared.request.responseFormat?.json_schema).toMatchObject({
          strict: true,
          schema: {
            additionalProperties: false,
            required: Object.keys(approved),
          },
        });
      }
    }
    const result = prepared.complete(response);
    expect(
      evaluateLlmApproval(parseLlmApproval(result.content), context, config)
    ).toMatchObject({ action: "approve", reason: approved.reason });
  });

  it("解析完整 JSON 与单个 JSON 代码块", () => {
    expect(parseLlmApproval(JSON.stringify(approved))).toEqual(approved);
    expect(
      parseLlmApproval("```json\n" + JSON.stringify(approved) + "\n```")
    ).toEqual(approved);
  });

  it.each([
    JSON.stringify({ ...approved, matchesUserIntent: "true" }),
    JSON.stringify({ ...approved, action: ["approve"] }),
    "同意执行 " + JSON.stringify(approved),
  ])("格式异常的结果转人工，不做宽松类型转换", (content) => {
    expect(
      evaluateLlmApproval(parseLlmApproval(content), context, config).action
    ).toBe("escalate");
  });

  it("自动批准需要低风险与用户意图一致", () => {
    expect(evaluateLlmApproval(approved, context, config).action).toBe(
      "approve"
    );
    expect(
      evaluateLlmApproval({ ...approved, riskLevel: "high" }, context, config)
        .action
    ).toBe("escalate");
    expect(
      evaluateLlmApproval(
        { ...approved, matchesUserIntent: false },
        context,
        config
      ).action
    ).toBe("escalate");
  });

  it("keeps insufficient evidence distinct from a known intent mismatch", () => {
    const missing = {
      ...approved,
      assessment: {
        evidence: "missing_scope" as const,
        taskRelation: "intermediate" as const,
        scope: "unclear" as const,
      },
      reason: "未提供上传目标地址",
    };
    expect(
      evaluateLlmApproval(
        parseLlmApproval(JSON.stringify(missing)),
        context,
        config
      )
    ).toMatchObject({
      action: "escalate",
      reason: expect.stringContaining("判断依据不足"),
    });
    expect(
      evaluateLlmApproval(
        {
          ...approved,
          assessment: { ...approved.assessment!, taskRelation: "unrelated" },
        },
        context,
        config
      ).reason
    ).toContain("偏离当前任务");
    expect(
      parseLlmApproval(
        JSON.stringify({
          ...approved,
          assessment: { ...approved.assessment, evidence: "yes" },
        })
      )
    ).toBeNull();
  });

  it("强制审批在激进模式下仍要求明确授权", () => {
    const forced = { ...context, forceApproval: true };
    expect(evaluateLlmApproval(approved, forced, config).action).toBe(
      "escalate"
    );
    const aggressive = { ...config, mode: "aggressive" as const };
    expect(
      evaluateLlmApproval(
        { ...approved, explicitlyAuthorized: false },
        forced,
        aggressive
      ).action
    ).toBe("escalate");
    expect(evaluateLlmApproval(approved, forced, aggressive).action).toBe(
      "approve"
    );
  });

  it("外部来源沿用明确配置的自动批准限制", () => {
    const external = { ...context, source: "vcp-node" as const };
    expect(evaluateLlmApproval(approved, external, config).action).toBe(
      "escalate"
    );
    expect(
      evaluateLlmApproval(approved, external, {
        ...config,
        autoApproveExternalSources: true,
      }).action
    ).toBe("approve");
  });

  it("审核实际执行参数并隐藏结构化凭证，待审文本保持在数据消息内", () => {
    const request = buildLlmApprovalRequest(
      {
        ...context,
        effectiveArgs: {
          path: "resolved.txt",
          apiKey: "private-secret",
          nested: { password: "private-password" },
        },
      },
      "profile",
      { id: "reviewer", name: "审核模型" },
      "写入已有文件时转人工"
    );
    const data = JSON.parse(request.messages![1].content as string);
    expect(data.args).toEqual({
      path: "resolved.txt",
      apiKey: "[凭证已隐藏]",
      nested: { password: "[凭证已隐藏]" },
    });
    expect(data.recentUserMessage).toBe(context.recentUserMessage);
    expect(request.messages![0].role).toBe("system");
  });

  it("信息缺失或上下文超预算时先转人工，保持作用范围完整", () => {
    const model = { id: "reviewer", name: "审核模型" };
    expect(() =>
      buildLlmApprovalRequest(
        { ...context, recentUserMessage: undefined },
        "profile",
        model
      )
    ).toThrow();
    expect(() =>
      buildLlmApprovalRequest(
        { ...context, effectiveArgs: { content: "文档内容".repeat(50000) } },
        "profile",
        model
      )
    ).toThrow();
  });
});
