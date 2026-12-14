import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

const callSystemOne = vi.hoisted(() => vi.fn());

vi.mock("@/llm-apis/system-one-core", () => ({
  callTypeSafeSystemOneApi: callSystemOne,
}));

import { createDecisionArbiter, describeArbitration } from "../index";
import { createDecisionArbiterState, setArbitrationConcurrency } from "../core";
import {
  DEFAULT_DECISION_ARBITRATION_CONFIG,
  DEFAULT_DECISION_CHANNEL_SETTINGS,
  type ArbitrationContext,
  type DecisionArbitrationConfig,
  type DecisionChannelSettings,
} from "../types";
import type { LlmProfile } from "@/types/llm-profiles";

function ctx(overrides: Partial<ArbitrationContext> = {}): ArbitrationContext {
  return {
    request: {
      requestId: "req-1",
      toolId: "aio-file-operator",
      methodName: "write_file",
      toolName: "文件写入",
      rawBlock: "",
      args: { path: "E:/tmp/a.txt" },
    },
    source: "orchestrator",
    forceApproval: false,
    ...overrides,
  };
}

function jevOk(answers: {
  risk: number;
  intent: number;
  verdict: string;
  confidence?: number;
}) {
  return {
    model: "jev-latest",
    answers: {
      ...Object.fromEntries(
        Object.entries({
          evidence: "sufficient",
          taskRelation: "direct",
          scope: "within_scope",
        }).map(([key, choice]) => [
          key,
          { type: "choice", choice, confidence: 0.95, probabilities: {} },
        ])
      ),
      risk: { type: "noul", noul: answers.risk },
      intent: { type: "noul", noul: answers.intent },
      verdict: {
        type: "choice",
        choice: answers.verdict,
        probabilities: {},
        confidence: answers.confidence ?? 0.95,
      },
    },
    usage: { inputTokens: 1, outputTokens: 0 },
  };
}

function buildDeps(
  config: Partial<DecisionArbitrationConfig> = {},
  channel: Partial<DecisionChannelSettings> = {}
) {
  const profile = {
    id: "profile-1",
    enabled: true,
    baseUrl: "https://api.typesafe.ai",
    apiKeys: ["k"],
    models: [
      {
        id: DEFAULT_DECISION_CHANNEL_SETTINGS.model,
        name: "JEV",
        capabilities: { decision: true },
      },
    ],
  } as unknown as LlmProfile;
  return {
    getChannelSettings: () => ({
      ...DEFAULT_DECISION_CHANNEL_SETTINGS,
      profileId: "profile-1",
      ...channel,
    }),
    getArbitrationConfig: () => ({
      ...DEFAULT_DECISION_ARBITRATION_CONFIG,
      ...config,
    }),
    getProfileById: (id: string) => (id === "profile-1" ? profile : undefined),
    callSystemOne,
    now: () => Date.now(),
  };
}

describe("createDecisionArbiter", () => {
  beforeEach(() => {
    callSystemOne.mockReset();
  });

  it("未启用配置时直接 escalate，不调用渠道", async () => {
    const arbiter = createDecisionArbiter(buildDeps());
    const decision = await arbiter.arbitrate(ctx());
    expect(decision.action).toBe("escalate");
    expect(callSystemOne).not.toHaveBeenCalled();
  });

  it("保守灰区命中静态危险特征时转人工", async () => {
    const arbiter = createDecisionArbiter(buildDeps({ enabled: true }));
    const decision = await arbiter.arbitrate(
      ctx({
        request: {
          requestId: "req-2",
          toolId: "shell",
          methodName: "exec",
          toolName: "shell",
          rawBlock: "",
          args: { command: "sudo rm -rf /" } as Record<string, string>,
        },
      })
    );
    expect(decision.action).toBe("escalate");
    expect(decision.reason).toContain("危险特征");
    expect(callSystemOne).not.toHaveBeenCalled();
  });

  it.each([
    [
      "bunx",
      "run",
      { executable: "C:/Program Files/Bun/bunx.exe", args: ["vitest", "run"] },
      ["system-scope-path"],
    ],
    ["安装依赖", "shell", { script: "bun install" }, []],
    ["构建测试", "shell", { script: "bun run build; bunx vitest run" }, []],
    ["Git", "shell", { script: "git status --short; git diff --stat" }, []],
    [
      "文件整理",
      "shell",
      { script: "Remove-Item -Recurse -Force ./.tmp/build" },
      ["destructive-command"],
    ],
    [
      "本地服务",
      "shell",
      { script: "bun run dev -- --host 0.0.0.0" },
      ["network-exposure"],
    ],
    [
      "内嵌脚本",
      "shell",
      { script: "node -e \"require('fs').writeFileSync('notes.txt', 'ok')\"" },
      ["dangerous-inline-script"],
    ],
    [
      "已安装程序",
      "run",
      { executable: "/usr/bin/python3", args: ["scripts/report.py"] },
      ["system-scope-path"],
    ],
    [
      "会话 Shell",
      "shell_session",
      { script: "Remove-Item -Recurse -Force ./.tmp/build" },
      ["destructive-command"],
    ],
    ["JS/TS", "run_js", { script: "await Bun.write('notes.txt', 'ok')" }, []],
    [
      "提权安装",
      "shell",
      { script: "sudo apt install ffmpeg" },
      ["privilege-escalation"],
    ],
  ])(
    "激进模式将%s交给模型审批并保留完整参数",
    async (_name, methodName, args, features) => {
      callSystemOne.mockResolvedValue(
        jevOk({ risk: 0.04, intent: 0.95, verdict: "approve" })
      );
      const request = ctx({
        request: {
          ...ctx().request,
          toolId: "process",
          toolName: "进程",
          methodName,
        },
        effectiveArgs: args,
        recentUserMessage: "执行这项开发操作，范围限于当前任务",
      });
      const decision = await createDecisionArbiter(
        buildDeps({ enabled: true, mode: "aggressive" })
      ).arbitrate(request);
      expect(decision.action).toBe("approve");
      expect(callSystemOne).toHaveBeenCalledTimes(1);
      expect(callSystemOne.mock.calls[0][1].state).toMatchObject({
        args,
        dangerFeatures: expect.arrayContaining(features),
        securityPolicy: features.length ? "force-approval" : "gray-zone",
      });
    }
  );

  it("激进模式的静态风险请求仍采用强制审批阈值并接受模型拒绝", async () => {
    const request = ctx({
      effectiveArgs: { command: "Remove-Item -Recurse ./.tmp/build" },
    });
    const deps = buildDeps({
      enabled: true,
      mode: "aggressive",
      autoRiskThreshold: 0.6,
      forceApprovalRiskThreshold: 0.1,
    });
    callSystemOne.mockResolvedValueOnce(
      jevOk({ risk: 0.2, intent: 0.99, verdict: "approve" })
    );
    const decision = await createDecisionArbiter(deps).arbitrate(request);
    expect(decision.action).toBe("escalate");
    expect(
      describeArbitration({
        origin: "jev",
        arbiter: decision.audit ?? undefined,
      })?.metrics
    ).toContainEqual(
      expect.objectContaining({
        key: "risk",
        percent: 20,
        requirement: { operator: "≤", percent: 10, met: false },
      })
    );
    callSystemOne.mockResolvedValueOnce(
      jevOk({ risk: 0.95, intent: 0.1, verdict: "deny" })
    );
    expect((await createDecisionArbiter(deps).arbitrate(request)).action).toBe(
      "deny"
    );
    expect(callSystemOne).toHaveBeenCalledTimes(2);
  });

  it("gray-zone 模式下强制审批直接转人工，不消耗 JEV", async () => {
    const arbiter = createDecisionArbiter(
      buildDeps({ enabled: true, mode: "gray-zone" })
    );
    const decision = await arbiter.arbitrate(ctx({ forceApproval: true }));
    expect(decision.action).toBe("escalate");
    expect(callSystemOne).not.toHaveBeenCalled();
  });

  it("渠道未配置时 fail-closed escalate", async () => {
    const arbiter = createDecisionArbiter(
      buildDeps({ enabled: true }, { profileId: null })
    );
    const decision = await arbiter.arbitrate(ctx());
    expect(decision.action).toBe("escalate");
    expect(callSystemOne).not.toHaveBeenCalled();
  });

  it("渠道 profile 不存在时 fail-closed escalate", async () => {
    const deps = buildDeps({ enabled: true });
    const arbiter = createDecisionArbiter({
      ...deps,
      getProfileById: () => undefined,
    });
    const decision = await arbiter.arbitrate(ctx());
    expect(decision.action).toBe("escalate");
  });

  it("渠道 profile 被停用后 fail-closed escalate，不沿用持久化配置", async () => {
    const deps = buildDeps({ enabled: true });
    const disabledProfile = {
      ...(deps.getProfileById("profile-1") as LlmProfile),
      enabled: false,
    };
    const arbiter = createDecisionArbiter({
      ...deps,
      getProfileById: () => disabledProfile,
    });
    const decision = await arbiter.arbitrate(ctx());
    expect(decision.action).toBe("escalate");
    expect(callSystemOne).not.toHaveBeenCalled();
  });

  it("channel.model 不在 profile 模型列表时 fail-closed escalate", async () => {
    const arbiter = createDecisionArbiter(
      buildDeps({ enabled: true }, { model: "removed-model" })
    );
    const decision = await arbiter.arbitrate(ctx());
    expect(decision.action).toBe("escalate");
    expect(callSystemOne).not.toHaveBeenCalled();
  });

  it("模型失去 decision 能力后 fail-closed escalate", async () => {
    const deps = buildDeps({ enabled: true });
    const noDecisionProfile = {
      ...(deps.getProfileById("profile-1") as LlmProfile),
      models: [
        { id: "jev-latest", name: "JEV", capabilities: { decision: false } },
      ],
    };
    const arbiter = createDecisionArbiter({
      ...deps,
      getProfileById: () => noDecisionProfile,
    });
    const decision = await arbiter.arbitrate(ctx());
    expect(decision.action).toBe("escalate");
    expect(callSystemOne).not.toHaveBeenCalled();
  });

  it("低风险高意图请求自动放行并返回审计快照", async () => {
    callSystemOne.mockResolvedValue(
      jevOk({ risk: 0.04, intent: 0.92, verdict: "approve" })
    );
    const arbiter = createDecisionArbiter(buildDeps({ enabled: true }));
    const decision = await arbiter.arbitrate(ctx());
    expect(decision.action).toBe("approve");
    expect(decision.audit?.risk).toBeCloseTo(0.04);
    expect(decision.audit?.degraded).toBe(false);
    expect(callSystemOne).toHaveBeenCalledTimes(1);
  });

  it("高风险请求直接拒绝（Jev 风险拦截）", async () => {
    callSystemOne.mockResolvedValue(
      jevOk({ risk: 0.9, intent: 0.3, verdict: "deny" })
    );
    const arbiter = createDecisionArbiter(buildDeps({ enabled: true }));
    const decision = await arbiter.arbitrate(ctx());
    expect(decision.action).toBe("deny");
  });

  it("aggressive 模式下强制审批以更严门槛放行", async () => {
    callSystemOne.mockResolvedValue(
      jevOk({ risk: 0.04, intent: 0.9, verdict: "approve" })
    );
    const arbiter = createDecisionArbiter(
      buildDeps({ enabled: true, mode: "aggressive" })
    );
    const decision = await arbiter.arbitrate(ctx({ forceApproval: true }));
    expect(decision.action).toBe("approve");
  });

  it("aggressive 模式下强制审批超过 forceApprovalRiskThreshold 不放行", async () => {
    callSystemOne.mockResolvedValue(
      jevOk({ risk: 0.6, intent: 0.9, verdict: "approve" })
    );
    const arbiter = createDecisionArbiter(
      buildDeps({ enabled: true, mode: "aggressive" })
    );
    const decision = await arbiter.arbitrate(ctx({ forceApproval: true }));
    expect(decision.action).toBe("escalate");
  });

  it("渠道 429 后有限重试成功", async () => {
    callSystemOne
      .mockRejectedValueOnce(new Error("HTTP 429 Too Many Requests"))
      .mockResolvedValueOnce(
        jevOk({ risk: 0.03, intent: 0.95, verdict: "approve" })
      );
    const arbiter = createDecisionArbiter(buildDeps({ enabled: true }));
    const decision = await arbiter.arbitrate(ctx());
    expect(decision.action).toBe("approve");
    expect(callSystemOne).toHaveBeenCalledTimes(2);
    expect(decision.telemetry?.retried).toBe(true);
  });

  it("渠道永久失败时 fail-closed escalate（绝不自动放行）", async () => {
    callSystemOne.mockRejectedValue(new Error("HTTP 401 Unauthorized"));
    const arbiter = createDecisionArbiter(
      buildDeps({ enabled: true }, { maxRetries: 0 })
    );
    const decision = await arbiter.arbitrate(ctx());
    expect(decision.action).toBe("escalate");
    expect(decision.audit?.degraded).toBe(true);
  });

  it("同一请求指纹 60s 内重复 escalate 时跳过仲裁（红线 8）", async () => {
    callSystemOne.mockResolvedValue(
      jevOk({ risk: 0.4, intent: 0.4, verdict: "escalate" })
    );
    const arbiter = createDecisionArbiter(buildDeps({ enabled: true }));

    const first = await arbiter.arbitrate(ctx());
    expect(first.action).toBe("escalate");
    expect(callSystemOne).toHaveBeenCalledTimes(1);

    const second = await arbiter.arbitrate(ctx());
    expect(second.action).toBe("escalate");
    expect(second.reason).toContain("短时间内");
    expect(callSystemOne).toHaveBeenCalledTimes(1);
  });

  it("不同请求指纹互不影响防循环记录", async () => {
    callSystemOne.mockResolvedValue(
      jevOk({ risk: 0.4, intent: 0.4, verdict: "escalate" })
    );
    const arbiter = createDecisionArbiter(buildDeps({ enabled: true }));

    await arbiter.arbitrate(ctx());
    await arbiter.arbitrate(
      ctx({
        request: {
          requestId: "req-3",
          toolId: "aio-file-operator",
          methodName: "write_file",
          toolName: "文件写入",
          rawBlock: "",
          args: { path: "E:/tmp/other.txt" },
        },
      })
    );
    expect(callSystemOne).toHaveBeenCalledTimes(2);
  });

  it("signal 已中止时直接 escalate，不调用渠道", async () => {
    const arbiter = createDecisionArbiter(buildDeps({ enabled: true }));
    const controller = new AbortController();
    controller.abort();
    const decision = await arbiter.arbitrate(ctx(), controller.signal);
    expect(decision.action).toBe("escalate");
    expect(callSystemOne).not.toHaveBeenCalled();
  });

  it("仲裁进行中 signal 中止 → 返回 escalate 且渠道调用被中止", async () => {
    const controller = new AbortController();
    callSystemOne.mockImplementation(
      (_profile, options: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener("abort", () => {
            reject(new Error("The operation was aborted"));
          });
        })
    );
    const arbiter = createDecisionArbiter(
      buildDeps({ enabled: true }, { maxRetries: 0 })
    );
    const decisionPromise = arbiter.arbitrate(ctx(), controller.signal);
    controller.abort();
    const decision = await decisionPromise;
    expect(decision.action).toBe("escalate");
    expect(decision.audit?.degraded).toBe(true);
  });

  it("isArbitrationEnabled 反映 Agent 配置开关", () => {
    const disabled = createDecisionArbiter(buildDeps());
    expect(disabled.isArbitrationEnabled(ctx())).toBe(false);

    const enabled = createDecisionArbiter(buildDeps({ enabled: true }));
    expect(enabled.isArbitrationEnabled(ctx())).toBe(true);
  });

  it("跨模型作用域的并发审核排队等待，取消排队项后继续审核其余请求", async () => {
    const state = createDecisionArbiterState();
    const gates: Array<(response: unknown) => void> = [];
    callSystemOne.mockImplementation(
      () => new Promise((resolve) => gates.push(resolve))
    );
    const review = (name: string, signal?: AbortSignal) =>
      createDecisionArbiter({
        ...buildDeps({ enabled: true, mode: "aggressive" }),
        state,
      }).arbitrate(ctx({ effectiveArgs: { command: name } }), signal);
    const running = [
      review("bun install"),
      review("bun run build"),
      review("git diff"),
    ];
    const controller = new AbortController();
    const cancelled = review("bunx vitest run", controller.signal);
    const queued = review("bun run check:frontend");
    expect(callSystemOne).toHaveBeenCalledTimes(3);
    controller.abort();
    expect((await cancelled).reason).toContain("取消");
    const approved = jevOk({ risk: 0.01, intent: 0.99, verdict: "approve" });
    gates[0](approved);
    await vi.waitFor(() => expect(callSystemOne).toHaveBeenCalledTimes(4));
    gates.slice(1).forEach((finish) => finish(approved));
    expect(
      (await Promise.all([...running, queued])).map(
        (decision) => decision.action
      )
    ).toEqual(["approve", "approve", "approve", "approve"]);
    expect(state.activeArbitrations).toBe(0);
    expect(state.waitingArbitrations).toHaveLength(0);
  });

  it("自定义并发上限，调高补满队列，调低等待在途审核释放名额", async () => {
    const state = createDecisionArbiterState();
    const gates: Array<(response: unknown) => void> = [];
    callSystemOne.mockImplementation(
      () => new Promise((resolve) => gates.push(resolve))
    );
    const deps = buildDeps(
      { enabled: true, mode: "aggressive" },
      { maxConcurrency: 1 }
    );
    const arbiter = createDecisionArbiter({ ...deps, state });
    const reviews = Array.from({ length: 4 }, (_, index) =>
      arbiter.arbitrate(ctx({ effectiveArgs: { index } }))
    );
    expect(callSystemOne).toHaveBeenCalledTimes(1);
    setArbitrationConcurrency(state, 3);
    await vi.waitFor(() => expect(callSystemOne).toHaveBeenCalledTimes(3));
    setArbitrationConcurrency(state, 1);
    const approved = jevOk({ risk: 0.01, intent: 0.99, verdict: "approve" });
    gates[0](approved);
    gates[1](approved);
    await Promise.all(reviews.slice(0, 2));
    expect(callSystemOne).toHaveBeenCalledTimes(3);
    gates[2](approved);
    await vi.waitFor(() => expect(callSystemOne).toHaveBeenCalledTimes(4));
    gates[3](approved);
    expect((await Promise.all(reviews)).map((result) => result.action)).toEqual(
      ["approve", "approve", "approve", "approve"]
    );
    expect(state.activeArbitrations).toBe(0);
  });

  it("isArbitrationEnabled 按 agentId 解析配置（无 Agent 时回落默认禁用）", () => {
    const deps = buildDeps();
    const arbiter = createDecisionArbiter({
      ...deps,
      getArbitrationConfig: (agentId?: string) => ({
        ...DEFAULT_DECISION_ARBITRATION_CONFIG,
        enabled: agentId === "agent-1",
      }),
    });
    expect(arbiter.isArbitrationEnabled(ctx({ agentId: "agent-1" }))).toBe(
      true
    );
    expect(arbiter.isArbitrationEnabled(ctx())).toBe(false);
  });
});

describe("createDecisionArbiter 普通 LLM 引擎", () => {
  const callLlm = vi.fn();
  const answer = {
    action: "approve",
    riskLevel: "low",
    matchesUserIntent: true,
    explicitlyAuthorized: true,
    reason: "操作在用户授权范围内",
    assessment: {
      evidence: "sufficient",
      taskRelation: "direct",
      scope: "within_scope",
    },
  };
  const llmContext = () =>
    ctx({
      recentUserMessage: "读取 workspace/input.txt",
      toolDescription: "读取指定路径的文本文件",
      effectiveArgs: { path: "workspace/input.txt" },
    });
  const deps = () => ({
    ...buildDeps({ enabled: true }, { engine: "llm", model: "reviewer" }),
    getProfileById: () =>
      ({
        id: "profile-1",
        enabled: true,
        models: [{ id: "reviewer", name: "审核模型" }],
      }) as LlmProfile,
    callLlm,
  });
  beforeEach(() => {
    callLlm.mockReset();
    callSystemOne.mockReset();
    callLlm.mockResolvedValue({ content: JSON.stringify(answer) });
  });

  it("通过普通聊天接口裁决并保留 LLM 来源和离散风险证据", async () => {
    const decision =
      await createDecisionArbiter(deps()).arbitrate(llmContext());
    expect(decision).toMatchObject({
      engine: "llm",
      action: "approve",
      audit: { engine: "llm", risk: null, confidence: null, llm: answer },
    });
    expect(callLlm.mock.calls[0][0]).toMatchObject({
      profileId: "profile-1",
      modelId: "reviewer",
      stream: false,
    });
    expect(callSystemOne).not.toHaveBeenCalled();
  });

  it("模型拒绝建议转人工并保留原因和原始判断", async () => {
    callLlm.mockResolvedValueOnce({
      content: JSON.stringify({ ...answer, action: "deny", riskLevel: "high" }),
    });
    expect(
      await createDecisionArbiter(deps()).arbitrate(llmContext())
    ).toMatchObject({
      action: "escalate",
      reason: expect.stringContaining(answer.reason),
      audit: {
        action: "escalate",
        llm: { action: "deny", riskLevel: "high", reason: answer.reason },
      },
    });
    callLlm.mockResolvedValueOnce({
      content: JSON.stringify({
        ...answer,
        action: "escalate",
        riskLevel: "medium",
      }),
    });
    expect(
      (await createDecisionArbiter(deps()).arbitrate(llmContext())).action
    ).toBe("escalate");
  });

  it("非结构化响应安全转人工", async () => {
    callLlm.mockResolvedValue({ content: "可以执行" });
    expect(
      await createDecisionArbiter(deps()).arbitrate(llmContext())
    ).toMatchObject({
      action: "escalate",
      audit: { engine: "llm", degraded: true },
    });
  });

  it("按共享预算处理限流重试", async () => {
    callLlm.mockRejectedValueOnce(new Error("429 rate limit"));
    const result = await createDecisionArbiter(deps()).arbitrate(llmContext());
    expect(result.action).toBe("approve");
    expect(callLlm).toHaveBeenCalledTimes(2);
    expect(result.telemetry?.retried).toBe(true);
  });

  it("取消后迟到的批准结果保持人工/取消路径", async () => {
    let finish!: (response: { content: string }) => void;
    callLlm.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const controller = new AbortController();
    const result = createDecisionArbiter(deps()).arbitrate(
      llmContext(),
      controller.signal
    );
    controller.abort();
    finish({ content: JSON.stringify(answer) });
    expect((await result).action).toBe("escalate");
  });

  it("保守灰区的危险操作在调用审核模型前转人工", async () => {
    const request = { ...llmContext(), effectiveArgs: { command: "rm -rf /" } };
    expect(
      (await createDecisionArbiter(deps()).arbitrate(request)).action
    ).toBe("escalate");
    expect(callLlm).not.toHaveBeenCalled();
  });

  it("激进模式将静态风险提示交给 LLM，批准仍需用户授权，拒绝建议转人工", async () => {
    const request = {
      ...llmContext(),
      effectiveArgs: { command: "Remove-Item -Recurse ./.tmp/build" },
    };
    const aggressive = () => ({
      ...deps(),
      getArbitrationConfig: () => ({
        ...DEFAULT_DECISION_ARBITRATION_CONFIG,
        enabled: true,
        mode: "aggressive" as const,
      }),
    });
    const decision =
      await createDecisionArbiter(aggressive()).arbitrate(request);
    expect(decision.action).toBe("approve");
    const data = JSON.parse(callLlm.mock.calls[0][0].messages[1].content);
    expect(data).toMatchObject({
      args: request.effectiveArgs,
      forceApproval: true,
      dangerFeatures: ["destructive-command"],
    });
    callLlm.mockResolvedValueOnce({
      content: JSON.stringify({ ...answer, explicitlyAuthorized: false }),
    });
    expect(
      (await createDecisionArbiter(aggressive()).arbitrate(request)).action
    ).toBe("escalate");
    callLlm.mockResolvedValueOnce({
      content: JSON.stringify({ ...answer, action: "deny", riskLevel: "high" }),
    });
    expect(
      (await createDecisionArbiter(aggressive()).arbitrate(request)).action
    ).toBe("escalate");
    expect(callLlm).toHaveBeenCalledTimes(3);
  });
});
