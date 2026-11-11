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
 * Tool Calling 核心逻辑单元测试
 *
 * 覆盖：协议解析、工具发现、方法执行（参数合并、类型适配、超时、安全策略、异步任务）
 *
 * 运行方式：
 *   bun run test src/tools/tool-calling
 *   bun run test:run
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { VcpToolCallingProtocol } from "../core/protocols/vcp-protocol";
import { parseToolRequests } from "../core/parser";
import {
  executeToolRequests as executeSavedToolRequests,
  type ExecutorOptions,
} from "../core/executor";
import { createToolDiscoveryService } from "../core/discovery";
import {
  processToolCallCycle as processSavedToolCallCycle,
  formatResultsForContext,
} from "../core/engine";
import { toolCatalog } from "@/services/tool-catalog";
import type { ToolCallConfig } from "../../../shared/agents/types";
import type { ParsedToolRequest } from "../../../shared/tool-calling/types";
import { stableJson } from "@/shared/runtime/json";
import type { JsonValue } from "@/shared/runtime/tools";
import { createCallingFixture } from "./mock-tools";
vi.mock("@/services/backend-tools-client", async () => {
  const { createCallingFixture } = await import("./mock-tools");
  const fixture = createCallingFixture();
  return { backendToolsClient: fixture.client, callingFixture: fixture };
});
import * as backendModule from "@/services/backend-tools-client";
const fixture = (
  backendModule as unknown as {
    callingFixture: ReturnType<typeof createCallingFixture>;
  }
).callingFixture;

// ============================================================
// 测试配置
// ============================================================

const defaultConfig: ToolCallConfig = {
  enabled: true,
  mode: "auto",
  toolToggles: {},
  autoApproveTools: {},
  autoApproveMethods: {},
  methodToggles: {},
  defaultToolEnabled: true,
  defaultAutoApprove: true,
  maxIterations: 5,
  timeout: 30000,
  parallelExecution: false,
  protocol: "vcp",
};

// Each scenario persists an Agent fixture before exercising the public executor.
// Config passed to the renderer remains a presentation/orchestration projection.
const savedAgents = new Map<string, NonNullable<ExecutorOptions["agent"]>>();
function savedAgent(config: ToolCallConfig) {
  const key = stableJson(config as unknown as JsonValue);
  let ref = savedAgents.get(key);
  if (!ref) {
    const agent = fixture.saveAgent({ toolCallConfig: config });
    ref = { id: agent.id, repositoryRevision: agent.repositoryRevision };
    savedAgents.set(key, ref);
  }
  return ref;
}
function executeToolRequests(
  requests: ParsedToolRequest[],
  options: ExecutorOptions
) {
  return executeSavedToolRequests(requests, {
    agent: savedAgent(options.config),
    ...options,
  });
}
function processToolCallCycle(
  text: string,
  options: Parameters<typeof processSavedToolCallCycle>[1]
) {
  return processSavedToolCallCycle(text, {
    agent: savedAgent(options.config),
    ...options,
  });
}

const protocol = new VcpToolCallingProtocol();
const discovery = createToolDiscoveryService();

// ============================================================
// 注册 / 注销 Mock 工具
// ============================================================

beforeAll(async () => {
  await fixture.ready;
  await toolCatalog.refresh();
});
afterAll(() => fixture.runtime.shutdown());

// ============================================================
// 1. 协议解析测试
// ============================================================

describe("VCP 协议解析", () => {
  it("解析单次工具调用请求", () => {
    const text = `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」hello world「末」
<<<[END_TOOL_REQUEST]>>>`;

    const requests = parseToolRequests(text, protocol);
    expect(requests).toHaveLength(1);
    expect(requests[0].toolId).toBe("mock-sync");
    expect(requests[0].methodName).toBe("echo");
    expect(requests[0].args.message).toBe("hello world");
  });

  it("解析批量工具调用请求（索引参数）", () => {
    const text = `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command1:「始」echo「末」,
message1:「始」first「末」,
command2:「始」echo「末」,
message2:「始」second「末」
<<<[END_TOOL_REQUEST]>>>`;

    const requests = parseToolRequests(text, protocol);
    expect(requests).toHaveLength(2);
    expect(requests[0].methodName).toBe("echo");
    expect(requests[0].args.message).toBe("first");
    expect(requests[1].methodName).toBe("echo");
    expect(requests[1].args.message).toBe("second");
  });

  it("保留标准 Content 字段中 Markdown 示例里的协议结束符", () => {
    const codeFence = "```";
    const text = `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
Content:「始」### 标题

${codeFence}text
JEV:「始」{意图类别} '子路由' 【核心Query/Payload】[参数约束1][参数约束2]「末」
Tag:
架构思辨, JSON去魅, 符号DSL
${codeFence}
「末」,
Tag:「始」架构思辨, JSON去魅, 符号DSL「末」
<<<[END_TOOL_REQUEST]>>>`;

    const requests = parseToolRequests(text, protocol);

    expect(requests).toHaveLength(1);
    expect(requests[0].args.Content).toContain("JEV:「始」{意图类别}");
    expect(requests[0].args.Content).toContain("Tag:");
    expect(requests[0].args.Content).toContain("JSON去魅, 符号DSL");
    expect(requests[0].args.Tag).toBe("架构思辨, JSON去魅, 符号DSL");
  });

  it("跳过 Markdown 代码块中的伪请求", () => {
    const text = `这是一段说明
\`\`\`
<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」should be ignored「末」
<<<[END_TOOL_REQUEST]>>>
\`\`\`
下面是真正的请求：
<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」real message「末」
<<<[END_TOOL_REQUEST]>>>`;

    const requests = parseToolRequests(text, protocol);
    expect(requests).toHaveLength(1);
    expect(requests[0].args.message).toBe("real message");
  });

  it("处理未闭合标签的容错", () => {
    const text = `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」incomplete
<<<[END_TOOL_REQUEST]>>>`;

    const requests = parseToolRequests(text, protocol);
    expect(requests).toHaveLength(1);
    // 未闭合的 message 值应被容错提取
    expect(requests[0].args.message).toBe("incomplete");
  });

  it("跳过被后续标准请求块中断的坏块并继续解析", () => {
    const text = `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」before-bad「末」
<<<[END_TOOL_REQUEST]>>>
<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」broken block has no end
<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」after-bad「末」
<<<[END_TOOL_REQUEST]>>>`;

    const requests = parseToolRequests(text, protocol);

    expect(requests).toHaveLength(2);
    expect(requests.map((request) => request.args.message)).toEqual([
      "before-bad",
      "after-bad",
    ]);
    expect(requests.every((request) => request.validation?.isValid)).toBe(true);
    expect(requests[1].rawBlock).not.toContain("broken block has no end");
  });

  it("独立的转义请求标记作为普通文本保留", () => {
    const text = `<<<[TOOL_REQUEST_ESCAPE]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」literal request example「末」
<<<[END_TOOL_REQUEST_ESCAPE]>>>`;
    expect(parseToolRequests(text, protocol)).toEqual([]);
  });

  it("参数中的转义请求标记保留为字面量并继续解析后续标准请求", () => {
    const message =
      "literal <<<[TOOL_REQUEST_ESCAPE]>>> example <<<[END_TOOL_REQUEST_ESCAPE]>>>";
    const text = `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」${message}「末」
<<<[END_TOOL_REQUEST]>>>
<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」after「末」
<<<[END_TOOL_REQUEST]>>>`;
    const requests = parseToolRequests(text, protocol);
    expect(requests.map((request) => request.args.message)).toEqual([
      message,
      "after",
    ]);
  });

  it.each(["", "ESCAPE", "exp"])(
    "只在 ESCAPE 参数中还原转义请求字面量（%s）",
    (variant) => {
      const literal =
        "<<<[TOOL_REQUEST_ESCAPE]>>>tool_name:「始」nested「末」<<<[END_TOOL_REQUEST_ESCAPE]>>>";
      const text = `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始${variant}」${literal}「末${variant}」,
Tag:「始」after-field「末」
<<<[END_TOOL_REQUEST]>>>`;
      const requests = parseToolRequests(text, protocol);
      expect(requests).toHaveLength(1);
      expect(requests[0].args.message).toBe(
        variant === "ESCAPE"
          ? literal.replace(/TOOL_REQUEST_ESCAPE/g, "TOOL_REQUEST")
          : literal
      );
      expect(requests[0].args.Tag).toBe("after-field");
      expect(requests[0].rawBlock).toBe(text);
    }
  );

  it("解析冒号后带可选空格的 ESCAPE 参数", () => {
    const text = `<<<[TOOL_REQUEST]>>>
tool_name: 「始」mock-sync「末」,
command: 「始」echo「末」,
message: 「始ESCAPE」含「始」「末」的内容「末ESCAPE」
<<<[END_TOOL_REQUEST]>>>`;

    const requests = parseToolRequests(text, protocol);

    expect(requests).toHaveLength(1);
    expect(requests[0].toolId).toBe("mock-sync");
    expect(requests[0].methodName).toBe("echo");
    expect(requests[0].args.message).toBe("含「始」「末」的内容");
  });

  it("ESCAPE 围栏内的请求标记不会中断外层块", () => {
    const text = `<<<[TOOL_REQUEST]>>>
tool_name:「始」FileOperator「末」,
path:「始ESCAPE」<<<[TOOL_REQUEST]>>>tool_name:「始」inner「末」<<<[END_TOOL_REQUEST]>>>「末ESCAPE」
<<<[END_TOOL_REQUEST]>>>`;

    const requests = parseToolRequests(text, protocol);

    expect(requests).toHaveLength(1);
    expect(requests[0].toolId).toBe("FileOperator");
    expect(requests[0].args.path).toContain("<<<[TOOL_REQUEST]>>>");
    expect(requests[0].args.path).toContain("<<<[END_TOOL_REQUEST]>>>");
  });

  it("执行解析保持严格，不接受 ESCAPE 字段的普通结束围栏", () => {
    const text = `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始ESCAPE」render-only recovery「末」
<<<[END_TOOL_REQUEST]>>>`;

    expect(parseToolRequests(text, protocol)).toHaveLength(0);
  });

  it("空文本返回空数组", () => {
    expect(parseToolRequests("", protocol)).toHaveLength(0);
    expect(parseToolRequests("   ", protocol)).toHaveLength(0);
  });
});

// ============================================================
// 2. 工具发现测试
// ============================================================

describe("工具发现", () => {
  it("发现所有 agentCallable 方法", () => {
    const methods = discovery.getDiscoveredMethods();
    const syncTool = methods.find((t) => t.toolId === "mock-sync");
    expect(syncTool).toBeDefined();
    // 除 notCallable 外的方法都应被发现。
    expect(syncTool!.methods.map((m) => m.name).sort()).toEqual([
      "add",
      "echo",
      "failWithCode",
      "readContext",
      "toggleFlag",
    ]);
  });

  it("识别异步方法", () => {
    const methods = discovery.getDiscoveredMethods();
    const asyncTool = methods.find((t) => t.toolId === "mock-async");
    expect(asyncTool).toBeDefined();
    const longTask = asyncTool!.methods.find((m) => m.name === "longTask");
    expect(longTask).toBeDefined();
    expect(longTask!.executionMode).toBe("async");
  });

  it("生成工具定义 Prompt", async () => {
    const prompt = await discovery.generatePrompt({
      agent: { id: savedAgent(defaultConfig).id },
      includeToolIds: ["mock-sync"],
    });
    expect(prompt).toContain("mock-sync");
    expect(prompt).toContain("<<<[TOOL_DEFINITION]>>>");
    expect(prompt).toContain("echo");
  });

  it("工具禁用时不生成 Prompt", async () => {
    const disabledConfig: ToolCallConfig = {
      ...defaultConfig,
      enabled: false,
    };
    const prompt = await discovery.generatePrompt({
      agent: { id: savedAgent(disabledConfig).id },
    });
    expect(prompt).toBe("");
  });
});

// ============================================================
// 3. 方法执行测试
// ============================================================

describe("方法执行", () => {
  it("执行同步方法并返回正确结果", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」hello「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const results = await executeToolRequests(requests, {
      config: defaultConfig,
    });

    expect(results).toHaveLength(1);
    expect(results[0].status, JSON.stringify(results[0])).toBe("success");
    expect(results[0].result).toBe("hello");
  });

  it("区分不同调用中的模型请求标识，并复用同一提交的后台回执", async () => {
    const text = `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」same payload「末」
<<<[END_TOOL_REQUEST]>>>`;
    const first = parseToolRequests(text, protocol);
    const second = parseToolRequests(text, protocol);
    expect(first[0].requestId).toBe(second[0].requestId);
    const one = (
      await executeToolRequests(first, { config: defaultConfig })
    )[0];
    const two = (
      await executeToolRequests(second, { config: defaultConfig })
    )[0];
    const retry = (
      await executeToolRequests(first, { config: defaultConfig })
    )[0];
    expect(one.status).toBe("success");
    expect(two.metadata?.taskId).not.toBe(one.metadata?.taskId);
    expect(retry.metadata?.taskId).toBe(one.metadata?.taskId);
  });

  it("参数类型自动适配：字符串转数字", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」add「末」,
a:「始」3「末」,
b:「始」5「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const onBeforeExecute = vi.fn(async () => "approved" as const);
    const results = await executeToolRequests(requests, {
      config: { ...defaultConfig, mode: "manual" },
      onBeforeExecute,
    });

    expect(results[0].status, JSON.stringify(results[0])).toBe("success");
    expect(results[0].result).toBe("8");
    expect(onBeforeExecute).toHaveBeenCalledWith(
      requests[0],
      expect.objectContaining({
        effectiveArgs: { a: 3, b: 5 },
        toolDescription: expect.any(String),
      })
    );
  });

  it("参数类型自动适配：字符串转布尔", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」toggleFlag「末」,
flag:「始」true「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const results = await executeToolRequests(requests, {
      config: defaultConfig,
    });

    expect(results[0].status, JSON.stringify(results[0])).toBe("success");
    expect(results[0].result).toBe("true");
  });

  it("拒绝调用未标记 agentCallable 的方法", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」notCallable「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const results = await executeToolRequests(requests, {
      config: defaultConfig,
    });

    expect(results[0].status, JSON.stringify(results[0])).toBe("error");
    expect(results[0].metadata?.failureType).toBe("METHOD_NOT_ALLOWED");
  });

  it("工具不存在时返回错误", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」non-existent-tool「末」,
command:「始」someMethod「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const results = await executeToolRequests(requests, {
      config: defaultConfig,
    });

    expect(results[0].status, JSON.stringify(results[0])).toBe("error");
    expect(results[0].metadata?.failureType).toBe("TOOL_NOT_FOUND");
  });

  it("保留后台结构化结果、执行元数据和持久任务标识", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」readContext「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const results = await executeToolRequests(requests, {
      config: defaultConfig,
    });

    expect(JSON.parse(results[0].result)).toEqual({ accepted: true });
    // mode:"auto" 下规则旁路自动放行，metadata 带出放行源标记（红线 7）
    expect(results[0].metadata).toMatchObject({
      taskId: expect.any(String),
      sourceCount: 2,
      approvalOrigin: "rule",
    });
  });

  it("保留工具错误的结构化失败类型", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」failWithCode「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );
    const results = await executeToolRequests(requests, {
      config: defaultConfig,
    });
    expect(results[0]).toMatchObject({
      status: "error",
      result: "forbidden",
      metadata: { failureType: "TEST_FORBIDDEN" },
    });
  });
});

// ============================================================
// 4. 超时保护测试
// ============================================================

describe("超时保护", () => {
  it("超时后返回错误", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-timeout「末」,
command:「始」longRunning「末」,
delayMs:「始」5000「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const timeoutConfig: ToolCallConfig = {
      ...defaultConfig,
      timeout: 100, // 100ms 超时，远小于 5000ms
    };

    const results = await executeToolRequests(requests, {
      config: timeoutConfig,
    });

    expect(results[0].status, JSON.stringify(results[0])).toBe("error");
    expect(results[0].result).toContain("超时");
    expect(fixture.getTimeoutSignal()?.aborted).toBe(true);
  }, 5000);
});

// ============================================================
// 5. 安全策略测试
// ============================================================

describe("安全策略", () => {
  it("uses saved Agent bindings even when the caller presents a permissive config", async () => {
    const agent = fixture.saveAgent({
      toolCallConfig: { ...defaultConfig, toolToggles: { "mock-sync": false } },
    });
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」blocked「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );
    const result = await executeSavedToolRequests(requests, {
      config: defaultConfig,
      agent: { id: agent.id, repositoryRevision: agent.repositoryRevision },
    });
    expect(result[0]).toMatchObject({
      status: "error",
      metadata: { failureType: "AGENT_TOOL_DISABLED" },
    });
  });

  it("resolves the current saved Agent after usage metadata advances its repository version", async () => {
    const initial = fixture.saveAgent({ toolCallConfig: defaultConfig });
    const used = fixture.saveAgent({
      ...initial,
      lastUsedAt: "2026-11-07T10:00:00Z",
    });
    const requests = [
      {
        requestId: "usage",
        toolId: "mock-sync",
        methodName: "echo",
        toolName: "mock-sync",
        args: { message: "current" },
        rawBlock: "",
      },
    ];
    const [result] = await executeSavedToolRequests(requests, {
      config: defaultConfig,
      agent: { id: initial.id },
    });
    expect(result).toMatchObject({ status: "success", result: "current" });
    expect(
      (await fixture.client.read(String(result.metadata!.taskId))).snapshot
        .agent
    ).toEqual({ id: used.id, revision: used.repositoryRevision });
  });

  it("requires an Agent for chat and accepts an explicit tester invocation", async () => {
    const request = {
      requestId: "tester",
      toolId: "mock-sync",
      methodName: "echo",
      toolName: "mock-sync",
      args: { message: "user" },
      rawBlock: "",
    };
    const missing = await executeSavedToolRequests([request], {
      config: defaultConfig,
    });
    expect(missing[0]).toMatchObject({
      status: "error",
      metadata: { failureType: "AGENT_REQUIRED" },
    });
    const explicit = await executeSavedToolRequests([request], {
      config: defaultConfig,
      caller: "user",
    });
    expect(explicit[0]).toMatchObject({ status: "success", result: "user" });
  });

  it("安全方法直接通过", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-security「末」,
command:「始」safeRead「末」,
path:「始」/tmp/test「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const results = await executeToolRequests(requests, {
      config: defaultConfig,
    });

    expect(results[0].status, JSON.stringify(results[0])).toBe("success");
    expect(results[0].result).toBe("read:/tmp/test");
  });

  it("安全策略要求审批时不受 auto 模式绕过", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-security「末」,
command:「始」dangerousWrite「末」,
path:「始」/tmp/test「末」,
content:「始」data「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const autoConfig: ToolCallConfig = {
      ...defaultConfig,
      mode: "auto",
      autoApproveTools: { "mock-security": true },
    };
    const onBeforeExecute = vi.fn(async () => "approved" as const);

    const results = await executeToolRequests(requests, {
      config: autoConfig,
      onBeforeExecute,
    });

    expect(onBeforeExecute).toHaveBeenCalledTimes(1);
    expect(results[0].status, JSON.stringify(results[0])).toBe("success");
    expect(results[0].result).toContain("wrote to /tmp/test");
  });

  it("无本地审批回调时保留待审批，由另一窗口处理", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
 tool_name:「始」mock-security「末」,
 command:「始」dangerousWrite「末」,
 path:「始」/tmp/test「末」,
 content:「始」data「末」
 <<<[END_TOOL_REQUEST]>>>`,
      protocol
    );
    const execution = executeToolRequests(requests, { config: defaultConfig });
    await vi.waitFor(async () => {
      const task = (await fixture.client.listApprovals()).find(
        (task) => task.operationId === requests[0].operationId
      );
      expect(task).toBeDefined();
      await fixture.client.resolveApproval({
        taskId: task!.id,
        approvalId: task!.approval!.id,
        decision: "deny",
      });
    });
    expect((await execution)[0].status).toBe("denied");
  });

  it("需要审批的方法在 manual 模式下被拒绝", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-security「末」,
command:「始」dangerousWrite「末」,
path:「始」/tmp/test「末」,
content:「始」data「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    // manual 模式 + 无自动批准 = 需要审批
    const manualConfig: ToolCallConfig = {
      ...defaultConfig,
      mode: "manual",
      autoApproveTools: {},
    };

    const results = await executeToolRequests(requests, {
      config: manualConfig,
      // 模拟用户拒绝
      onBeforeExecute: async () => "rejected" as const,
    });

    expect(results[0].status, JSON.stringify(results[0])).toBe("denied");
  });
});

// ============================================================
// 6. 参数合并优先级测试
// ============================================================

describe("参数合并优先级", () => {
  it("领域默认值 < LLM 实时参数", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-schema「末」,
command:「始」getConfig「末」,
theme:「始」dark「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const results = await executeToolRequests(requests, {
      config: defaultConfig,
    });

    expect(results[0].status, JSON.stringify(results[0])).toBe("success");
    const parsed = JSON.parse(results[0].result);
    // LLM 传入的 theme=dark 覆盖 领域默认的 light
    expect(parsed.theme).toBe("dark");
    // fontSize 未传入，使用 领域默认值 14
    expect(parsed.fontSize).toBe(14);
  });

  it("Agent 预设覆盖 领域默认值", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-schema「末」,
command:「始」getConfig「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const presetConfig: ToolCallConfig = {
      ...defaultConfig,
      toolSettings: {
        "mock-schema": { theme: "blue", fontSize: 18 },
      },
    };

    const results = await executeToolRequests(requests, {
      config: presetConfig,
    });

    expect(results[0].status, JSON.stringify(results[0])).toBe("success");
    const parsed = JSON.parse(results[0].result);
    // Agent 预设覆盖 领域默认值
    expect(parsed.theme).toBe("blue");
    expect(parsed.fontSize).toBe(18);
  });

  it("LLM 实时参数 > Agent 预设 > 领域默认值", async () => {
    const requests = parseToolRequests(
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-schema「末」,
command:「始」getConfig「末」,
theme:「始」red「末」
<<<[END_TOOL_REQUEST]>>>`,
      protocol
    );

    const presetConfig: ToolCallConfig = {
      ...defaultConfig,
      toolSettings: {
        "mock-schema": { theme: "blue", fontSize: 18 },
      },
    };

    const results = await executeToolRequests(requests, {
      config: presetConfig,
    });

    expect(results[0].status, JSON.stringify(results[0])).toBe("success");
    const parsed = JSON.parse(results[0].result);
    // LLM 实时参数 red 覆盖 Agent 预设 blue
    expect(parsed.theme).toBe("red");
    // fontSize 未由 LLM 传入，使用 Agent 预设 18
    expect(parsed.fontSize).toBe(18);
  });
});

// ============================================================
// 7. 完整周期测试
// ============================================================

describe("完整工具调用周期", () => {
  it("解析 → 执行 → 格式化结果", async () => {
    const text = `<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」cycle test「末」
<<<[END_TOOL_REQUEST]>>>`;

    const cycleResult = await processToolCallCycle(text, {
      protocol,
      config: defaultConfig,
    });

    expect(cycleResult.hasToolRequests).toBe(true);
    expect(cycleResult.parsedRequests).toHaveLength(1);
    expect(cycleResult.executionResults).toHaveLength(1);
    expect(cycleResult.executionResults[0].status).toBe("success");

    const formatted = formatResultsForContext(
      cycleResult.executionResults,
      protocol
    );
    expect(formatted).toContain("cycle test");
    expect(formatted).toContain("SUCCESS");
  });

  it("无工具请求时返回空周期", async () => {
    const cycleResult = await processToolCallCycle("普通文本，无工具请求", {
      protocol,
      config: defaultConfig,
    });

    expect(cycleResult.hasToolRequests).toBe(false);
    expect(cycleResult.parsedRequests).toHaveLength(0);
    expect(cycleResult.executionResults).toHaveLength(0);
  });
});
