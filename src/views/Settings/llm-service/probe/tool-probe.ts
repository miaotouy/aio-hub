// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { classifyProbeError, type TransportObserver } from "@aiohub/llm-core";
import type {
  LlmMessage,
  LlmRequestOptions,
  LlmResponse,
} from "@/llm-apis/types";
import { resolveNativeToolAdapter } from "@/shared/chat/native-tool-adapter";
import { nativeToolReplay } from "@/shared/chat/native-tool-replay";
import { inspectorHookRegistry } from "@/tools/llm-inspector/core/hookRegistry";
import { getProbeEndpointDefinition } from "./endpoint-options";
import type {
  ProbeErrorCategory,
  ToolProbeRequest,
  ToolProbeResult,
} from "./types";

const TOOL = "sample_lookup";
const QUESTION: LlmMessage = {
  role: "user",
  content:
    "请在同一轮分别调用两次查询工具，查询虚构对象 FIR 和 MOSS。两次都用快速模式，按顺序取温度和湿度两个字段。收到工具结果后直接结束，只输出 JSON 对象，键为查到的对象名，值为对应的结果码字符串。",
};

function challenge() {
  const fast = `F${crypto.randomUUID().slice(0, 8)}`;
  const slow = `F${crypto.randomUUID().slice(0, 8)}`;
  const tools: LlmRequestOptions["tools"] = [
    {
      type: "function",
      function: {
        name: TOOL,
        description: "按对象查询虚构观测站，每次查询一个对象，返回结果码。",
        parameters: {
          type: "object",
          additionalProperties: false,
          required: ["station", "options"],
          properties: {
            station: { type: "string", description: "对象名" },
            options: {
              type: "object",
              additionalProperties: false,
              required: ["mode", "fields"],
              properties: {
                mode: {
                  type: "string",
                  enum: [slow, fast].sort(),
                  description: `快速模式用 ${fast}，精细模式用 ${slow}`,
                },
                fields: {
                  type: "array",
                  items: { type: "string", enum: ["temperature", "humidity"] },
                },
              },
            },
          },
        },
      },
    },
  ];
  return { tools, fast };
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value;
  } catch {
    /* Invalid JSON is a probe finding. */
  }
}

function checkCall(
  call: NonNullable<LlmResponse["toolCalls"]>[number],
  fast: string,
  issues: Set<string>
) {
  if (call.function.name !== TOOL) {
    issues.add("工具名错误");
    return;
  }
  const args = parseObject(call.function.arguments);
  const options = args?.options;
  if (
    !args ||
    !options ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    issues.add("缺少合法的嵌套对象");
    return;
  }
  const { mode, fields } = options as Record<string, unknown>;
  const station = args.station;
  const validStation = station === "FIR" || station === "MOSS";
  const validFields =
    Array.isArray(fields) &&
    fields.length === 2 &&
    fields[0] === "temperature" &&
    fields[1] === "humidity";
  const extra =
    Object.keys(args).length !== 2 || Object.keys(options).length !== 2;
  if (!validStation) issues.add("对象名错误");
  if (mode !== fast) issues.add("模式枚举错误");
  if (!validFields) issues.add("字段数组或顺序错误");
  if (extra) issues.add("对象字段数量错误");
  if (validStation && mode === fast && validFields && !extra) return station;
}

const failureLabels: Record<ProbeErrorCategory, string> = {
  authentication: "请检查渠道密钥",
  authorization: "渠道拒绝访问",
  "rate-limit": "渠道限流，请稍后重试",
  "bad-request": "渠道拒收工具请求",
  "model-unavailable": "请检查型号和端点",
  "unsupported-capability": "当前协议无法发送原生工具",
  configuration: "请检查聊天协议与模型配置",
  network: "网络连接失败",
  proxy: "代理连接失败",
  timeout: "请求超时",
  provider: "渠道服务异常",
  cancelled: "已停止自检",
  unknown: "请求失败，请查看渠道诊断",
};

type Send = (options: Partial<LlmRequestOptions>) => Promise<LlmResponse>;

export async function runToolProbe(
  { profile, modelId, endpointType = "auto", signal }: ToolProbeRequest,
  now: () => number,
  monotonicNow: () => number,
  prepare: (requestId: string, observer: TransportObserver) => Promise<Send>
): Promise<ToolProbeResult> {
  const start = monotonicNow();
  const id = `tool-probe-${crypto.randomUUID()}`;
  const result: ToolProbeResult = {
    kind: "inference",
    capability: "chat",
    profileId: profile.id,
    profileName: profile.name,
    modelId,
    endpointType,
    success: false,
    phase: "prepare",
    outcome: "unsupported",
    summary: "",
    testedAt: now(),
    totalMs: 0,
    rounds: 0,
    callCount: 0,
    validCallCount: 0,
    matchedCount: 0,
  };
  const issues = new Set<string>();
  function finish(outcome: ToolProbeResult["outcome"], message: string) {
    result.totalMs = Math.max(0, monotonicNow() - start);
    result.success = outcome === "passed";
    result.outcome = outcome;
    if (result.callCount === 1) issues.add("本轮只收到一次调用");
    if (message) issues.add(message);
    result.summary = [...issues].join("；");
    if (result.success) result.responsePreview = result.summary;
    else {
      result.category ??= result.rounds ? "provider" : "configuration";
      result.errorMessage = result.summary;
    }
    return result;
  }
  try {
    signal?.throwIfAborted();
    if (
      endpointType !== "auto" &&
      getProbeEndpointDefinition(endpointType).capability !== "chat"
    )
      return finish("unsupported", "请先选择聊天端点");
    const model = profile.models.find((item) => item.id === modelId);
    const adapter = resolveNativeToolAdapter(profile, modelId, "chat");
    if (!model || !adapter)
      return finish("unsupported", "请选择已配置原生工具协议的聊天模型");
    result.endpointType =
      adapter === "openai-chat-completions" ? "openai-chat" : adapter;
    // Unmarked models can be checked before enabling tools. Only the probe draft changes.
    model.capabilities = { ...model.capabilities, toolUse: true };
    const send = await prepare(id, {
      onResponseStart: () => {
        result.firstByteMs ??= Math.max(0, monotonicNow() - start);
      },
    });
    const { tools, fast } = challenge();
    async function round(messages: LlmMessage[]) {
      signal?.throwIfAborted();
      const requestId = `${id}-${++result.rounds}`;
      const inspectorContext = inspectorHookRegistry.shouldCaptureInternal()
        ? {
            ...inspectorHookRegistry.getContext(id),
            requestId,
            toolName: "settings-llm-service",
            purpose: "system-probe",
            profileId: profile.id,
            modelId,
            probeKind: "inference",
            probeCapability: "chat",
            probeEndpointType: result.endpointType,
          }
        : undefined;
      if (inspectorContext)
        inspectorHookRegistry.setContext(requestId, inspectorContext);
      try {
        const response = await send({
          requestId,
          inspectorContext,
          _forceChatMode: true,
          messages,
          tools,
          managedNativeTools: adapter,
          stream: false,
          maxTokens: 2048,
        });
        if (response.usage) {
          const prior = result.usage;
          result.usage = {
            promptTokens:
              (prior?.promptTokens ?? 0) + response.usage.promptTokens,
            completionTokens:
              (prior?.completionTokens ?? 0) + response.usage.completionTokens,
            totalTokens: (prior?.totalTokens ?? 0) + response.usage.totalTokens,
          };
        }
        signal?.throwIfAborted();
        result.phase = "semantic-validation";
        return response;
      } finally {
        inspectorHookRegistry.deleteContext(requestId);
      }
    }
    const first = await round([QUESTION]);
    const calls = first.toolCalls ?? [];
    result.callCount = calls.length;
    if (!calls.length)
      return first.content.trim()
        ? finish("text-only", "仅收到文字，未收到原生调用")
        : finish("empty", "首轮返回空内容");
    if (
      calls.length > 2 ||
      calls.some((c) => !c.id?.trim()) ||
      new Set(calls.map((c) => c.id)).size !== calls.length
    )
      return finish(
        "invalid-calls",
        calls.length > 2
          ? `收到 ${calls.length} 次调用，预期两次`
          : "调用 ID 缺失或重复"
      );
    const expected = new Map<string, string>();
    const outputs = calls.map((call) => {
      const station = checkCall(call, fast, issues);
      if (!station || expected.has(station)) {
        if (station) issues.add("重复查询同一对象");
        return {
          requestId: call.id,
          status: "error" as const,
          result: "参数错误",
        };
      }
      const code = `R${crypto.randomUUID().slice(0, 8)}-${expected.size + 1}`;
      expected.set(station, code);
      return { requestId: call.id, status: "success" as const, result: code };
    });
    result.validCallCount = expected.size;
    if (!expected.size) return finish("invalid-arguments", "");
    const reply = await round([
      QUESTION,
      ...nativeToolReplay(adapter, first, calls, outputs),
    ]);
    const values = parseObject(
      reply.content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1")
    );
    for (const [station, code] of expected)
      if (values?.[station] === code) result.matchedCount++;
    if (
      reply.toolCalls?.length ||
      result.matchedCount !== expected.size ||
      Object.keys(values ?? {}).length !== expected.size
    )
      return finish(
        "result-mismatch",
        reply.toolCalls?.length
          ? "续答再次请求工具"
          : "续答缺少结果或对象与结果码未配对"
      );
    if (expected.size !== calls.length)
      return finish("invalid-arguments", "有效调用的回执已匹配");
    if (calls.length === 1) return finish("single-call", "参数和回执已匹配");
    return finish("passed", "两次原生调用的嵌套对象、枚举、数组和回执均匹配");
  } catch (error) {
    const { category, phase, status } = classifyProbeError(error, signal);
    Object.assign(result, { category, phase, status });
    if (category === "cancelled")
      return finish("cancelled", failureLabels.cancelled);
    if (
      !result.rounds &&
      error instanceof Error &&
      error.name === "UnresolvedModelRouteError"
    ) {
      result.phase = "prepare";
      result.category = "configuration";
      return finish("unsupported", "请在模型编辑器选择聊天协议后重试");
    }
    const rejected = category === "bad-request" || status === 422;
    const label = rejected
      ? "渠道拒收工具请求，请核对协议"
      : failureLabels[category];
    return finish(
      rejected ? "protocol-rejected" : "request-failed",
      `${["准备", "首轮", "回传"][result.rounds]}：${label}${status ? `（HTTP ${status}）` : ""}`
    );
  } finally {
    inspectorHookRegistry.deleteContext(id);
  }
}
