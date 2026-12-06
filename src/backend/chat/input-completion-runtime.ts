// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import os from "node:os";
import { version } from "../../../package.json";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import type { BackendServices } from "../services";
import type {
  ChatInputCompletionCommand,
  ChatInputRpc,
} from "../../shared/runtime/chat-input";
import { isEntityId } from "../../shared/runtime/entity-id";
import {
  resolveSavedAgent,
  validateAgentReference,
} from "../tools/agent-policy";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
export class ChatInputCompletionError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ChatInputCompletionError";
  }
}
function invalid(): never {
  throw new ChatInputCompletionError(
    "INVALID_INPUT_COMPLETION",
    "输入补全参数无效，请重新发起"
  );
}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function requestId(value: unknown): string {
  if (!isEntityId(value)) invalid();
  return value as string;
}
function command(value: unknown): ChatInputCompletionCommand {
  if (
    !object(value) ||
    Object.keys(value).some(
      (key) =>
        !["requestId", "text", "agent", "modelOverride", "sessionId"].includes(
          key
        )
    )
  )
    invalid();
  requestId(value.requestId);
  if (value.sessionId !== undefined && !isEntityId(value.sessionId)) invalid();
  if (
    typeof value.text !== "string" ||
    !value.text.trim() ||
    Buffer.byteLength(value.text, "utf8") > 1024 * 1024
  )
    invalid();
  if (value.agent !== undefined)
    validateAgentReference(
      value.agent as ChatInputCompletionCommand["agent"] & {}
    );
  if (value.modelOverride !== undefined) {
    const model = value.modelOverride;
    if (
      !object(model) ||
      Object.keys(model).some(
        (key) => !["profileId", "modelId"].includes(key)
      ) ||
      Object.values(model).some(
        (item) => typeof item !== "string" || !item || item.length > 256
      )
    )
      invalid();
  }
  const data = value as unknown as ChatInputCompletionCommand;
  if (
    !data.agent &&
    (!data.modelOverride?.profileId || !data.modelOverride?.modelId)
  )
    invalid();
  return structuredClone(data);
}
/** Backend owns bounded transient model scopes; draft publication remains a window operation. */
export class ChatInputCompletionRuntime {
  private active = new Map<
    string,
    { abort: AbortController; result: Promise<string> }
  >();
  private stopping?: Promise<void>;
  constructor(
    private backend: BackendServices,
    private models: Pick<ChannelModelServices, "createScope">
  ) {}
  call(method: keyof ChatInputRpc, value: unknown): Promise<string> | boolean {
    if (method === "chat.completeInput") return this.complete(value);
    if (!object(value) || Object.keys(value).some((key) => key !== "requestId"))
      invalid();
    const entry = this.active.get(requestId(value.requestId));
    if (!entry) return false;
    entry.abort.abort(
      new ChatInputCompletionError(
        "INPUT_COMPLETION_CANCELED",
        "输入补全已取消"
      )
    );
    return true;
  }
  private complete(value: unknown): Promise<string> {
    if (this.stopping)
      throw new ChatInputCompletionError(
        "RUNTIME_STOPPED",
        "输入补全服务正在退出"
      );
    const input = command(value);
    if (this.active.has(input.requestId))
      throw new ChatInputCompletionError(
        "INPUT_COMPLETION_CONFLICT",
        "该输入补全仍在处理中"
      );
    if (this.active.size >= 8)
      throw new ChatInputCompletionError(
        "INPUT_COMPLETION_BUSY",
        "正在处理的输入补全较多，请稍后重试"
      );
    const abort = new AbortController();
    const timer = setTimeout(
      () =>
        abort.abort(
          new ChatInputCompletionError(
            "INPUT_COMPLETION_TIMEOUT",
            "输入补全超时，请检查模型设置后重试"
          )
        ),
      90000
    );
    timer.unref();
    const result = this.execute(input, abort.signal)
      .catch((error) => {
        if (abort.signal.aborted) throw abort.signal.reason;
        throw error;
      })
      .finally(() => {
        clearTimeout(timer);
        this.active.delete(input.requestId);
      });
    this.active.set(input.requestId, { abort, result });
    return result;
  }
  private async execute(
    input: ChatInputCompletionCommand,
    signal: AbortSignal
  ): Promise<string> {
    const agent = input.agent
      ? await waitForOwnerOperation(
          () => resolveSavedAgent(this.backend.agents, input.agent!),
          signal
        )
      : undefined;
    const profileId = input.modelOverride?.profileId || agent?.profileId;
    const modelId = input.modelOverride?.modelId || agent?.modelId;
    if (!profileId || !modelId)
      throw new ChatInputCompletionError(
        "INPUT_COMPLETION_MODEL_REQUIRED",
        "请选择输入补全使用的智能体或模型"
      );
    const scope = await this.models.createScope({
      signal,
      headers: {
        appName: "AIO Hub",
        appVersion: version,
        userAgent: `AIOHub/${version}`,
        secChUa: '"AIO Hub"',
        secChUaPlatform: os.platform(),
        acceptLanguage: Intl.DateTimeFormat().resolvedOptions().locale,
      },
    });
    try {
      const response = await waitForOwnerOperation(
        () =>
          scope.sendRequest(
            {
              profileId,
              modelId,
              signal,
              stream: false,
              thinkingEnabled: false,
              textResult: {
                name: "input_completion",
                field: "completion",
                description: "在用户原文后直接追加的内容，沿用原文语言和格式",
                allowEmpty: true,
              },
              messages: [
                {
                  role: "system",
                  content:
                    "You are a helpful writing assistant. Complete the user's text naturally. Do not repeat the input. Output ONLY the completion part.",
                },
                { role: "user", content: input.text },
              ],
              inspectorContext: {
                toolName: "llm-chat",
                purpose: "complete-input",
              },
              temperature: 0.3,
              maxTokens: 200,
            },
            {
              toolId: "llm-chat",
              purpose: "complete-input",
              sessionId: input.sessionId,
              agentId: agent?.id,
              agentName: agent?.name,
              taskId: input.requestId,
            }
          ),
        signal
      );
      signal.throwIfAborted();
      return response.content;
    } finally {
      await scope.dispose();
    }
  }
  shutdown(): Promise<void> {
    return (this.stopping ??= (async () => {
      for (const entry of this.active.values())
        entry.abort.abort(
          new ChatInputCompletionError(
            "INPUT_COMPLETION_CANCELED",
            "输入补全已取消"
          )
        );
      await Promise.allSettled(
        Array.from(this.active.values(), (entry) => entry.result)
      );
    })());
  }
}
