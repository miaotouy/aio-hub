import { describe, expect, it } from "vitest";
import { buildJevQuestionnaire } from "../jevQuestionnaire";
import { buildLlmApprovalRequest } from "../llmApproval";
import { buildApprovalMaterial } from "../material";
import type { ArbitrationContext } from "../types";

const context = (): ArbitrationContext => ({
  request: {
    requestId: "r",
    toolId: "process",
    methodName: "shell",
    toolName: "Shell",
    rawBlock: "",
    args: {},
  },
  source: "background",
  forceApproval: true,
  toolDescription: "Run a shell script in the specified working directory",
  effectiveArgs: {
    script: "echo start\n" + "echo working\n".repeat(100) + "git diff --stat",
    cwd: "E:/project",
  },
  conversation: {
    userMessages: [
      {
        messageId: "goal",
        text: "请修复本地启动问题，保留用户文件。".repeat(40),
      },
      { messageId: "continue", text: "继续" },
    ],
    recentActivity: [
      { messageId: "result", source: "tool", text: "启动失败：缺少依赖" },
    ],
    omittedUserMessages: 0,
  },
});

describe("approval material contract", () => {
  it("both engines receive the same original instructions, execution evidence and complete script", () => {
    const ctx = context();
    const jev = buildJevQuestionnaire(ctx).request.state;
    const llm = buildLlmApprovalRequest(ctx, "p", {
      id: "m",
      name: "Reviewer",
    });
    const data = JSON.parse(llm.messages![1].content as string);
    expect(data).toEqual(jev);
    expect(data).toMatchObject({
      args: ctx.effectiveArgs,
      conversation: ctx.conversation,
      tool: { description: ctx.toolDescription },
      forceApproval: true,
    });
  });

  it("preserves nested arguments, redacts credentials and removes old supporting activity first", () => {
    const ctx = context();
    ctx.effectiveArgs = {
      operations: [
        { target: { path: "E:/project/src/main.ts", apiKey: "private" } },
      ],
      script: "echo working\n".repeat(800),
    };
    ctx.conversation!.recentActivity = [
      { messageId: "old", source: "tool", text: "old output ".repeat(500) },
      { messageId: "new", source: "assistant", text: "正在准备修复依赖" },
    ];
    const { material } = buildApprovalMaterial(ctx, 4_500);
    expect(material.args).toEqual({
      ...ctx.effectiveArgs,
      operations: [
        { target: { path: "E:/project/src/main.ts", apiKey: "[凭证已隐藏]" } },
      ],
    });
    expect(material.conversation.userMessages).toEqual(
      ctx.conversation!.userMessages
    );
    expect(material.conversation.recentActivity).toEqual([
      ctx.conversation!.recentActivity[1],
    ]);
    expect(ctx.conversation!.recentActivity).toHaveLength(2);
  });

  it("escalates oversized arguments rather than approving a truncated operation", () => {
    const ctx = context();
    ctx.effectiveArgs = { script: "echo large script\n".repeat(20_000) };
    expect(() => buildJevQuestionnaire(ctx)).toThrow("审批材料超过上下文预算");
    expect(() =>
      buildLlmApprovalRequest(ctx, "p", { id: "m", name: "Reviewer" })
    ).toThrow("审批材料超过上下文预算");
  });

  it("preserves a large script within the model's token capacity", () => {
    const ctx = context();
    const script = "console.log('working');\n".repeat(1_800);
    ctx.effectiveArgs = { script };
    expect(script.length).toBeGreaterThan(16_000);
    expect((buildJevQuestionnaire(ctx).request.state as any).args.script).toBe(
      script
    );
    const llm = buildLlmApprovalRequest(ctx, "p", {
      id: "m",
      name: "Reviewer",
      tokenLimits: { contextLength: 65_536 },
    });
    expect(JSON.parse(llm.messages![1].content as string).args.script).toBe(
      script
    );
    expect(() =>
      buildLlmApprovalRequest(ctx, "p", {
        id: "small",
        name: "Small",
        tokenLimits: { contextLength: 4_096 },
      })
    ).toThrow("审批材料超过上下文预算");
  });
});
