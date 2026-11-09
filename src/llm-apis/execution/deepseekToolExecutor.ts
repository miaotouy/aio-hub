// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { readWireResponseJson, type WireResponse } from "@aiohub/llm-core";
import type { LlmProfile } from "../../types/llm-profiles";
import type { ChatAdapterPorts } from "./chatAdapterPorts";
import type { ModelRequestPorts } from "./modelRequestExecutor";
import { createOpenAiHeaders } from "../adapters/openai/headers";
import { LlmProxyError } from "../errors";
import { waitForKeyOperation } from "../configuration/keyOperation";
import {
  buildDeepSeekToolUrl,
  deepSeekToolHttpError,
  DeepSeekToolsError,
  fetchDeepSeekTool,
  searchDeepSeekTool,
  type DeepSeekToolRequest,
  type DeepSeekSearchOptions,
} from "../adapters/deepseek/tool-protocol";

export interface DeepSeekToolPorts extends ChatAdapterPorts {
  profiles: readonly LlmProfile[];
  keys: ModelRequestPorts["keys"];
}
/** Tool endpoints select a saved physical DeepSeek channel; one user operation sends one request. */
export function createDeepSeekToolExecutor(
  ports: DeepSeekToolPorts,
  profileId?: string
) {
  const request: DeepSeekToolRequest = async (operation, body, options) => {
    options.signal?.throwIfAborted();
    const timeout = options.timeout ?? 20000;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120000)
      throw new DeepSeekToolsError(
        "INVALID_TIMEOUT",
        "网页请求超时应在 1～120000 毫秒以内"
      );
    const signal = AbortSignal.any([
      ...(options.signal ? [options.signal] : []),
      AbortSignal.timeout(timeout),
    ]);
    const profile = ports.profiles.find(
      (p) =>
        p.enabled && p.type === "deepseek" && (!profileId || p.id === profileId)
    );
    if (!profile)
      throw new DeepSeekToolsError(
        "MISSING_PROFILE",
        profileId
          ? "所选 DeepSeek 渠道已失效，请在配置渠道中重新选择或启用渠道"
          : "请在网页搜索的配置渠道中添加并启用 DeepSeek 渠道"
      );
    const endpoint = buildDeepSeekToolUrl(profile.baseUrl, operation);
    const key = await waitForKeyOperation(
      () => ports.keys.pickKey(profile),
      signal
    );
    signal.throwIfAborted();
    if (!key)
      throw new DeepSeekToolsError(
        "MISSING_API_KEY",
        "请在配置渠道中填写所选 DeepSeek 渠道的 API Key"
      );
    let response: WireResponse;
    try {
      response = await ports.transport.send(
        {
          method: "POST",
          url: endpoint,
          streaming: false,
          headers: {
            ...createOpenAiHeaders(
              { ...profile, apiKeys: [key.trim()] },
              undefined,
              ports.resolveCustomHeaders
            ),
            "Content-Type": "application/json; charset=utf-8",
          },
          // A text body preserves provider JSON verbatim through the shared network stack.
          body: { kind: "text", value: JSON.stringify(body) },
        },
        {
          requestId: crypto.randomUUID(),
          signal,
          timeoutMs: timeout,
          network: {
            strategy: profile.networkStrategy,
            relaxInvalidCerts: profile.relaxIdCerts,
            http1Only: profile.http1Only,
          },
        }
      );
      signal.throwIfAborted();
      if (response.status < 200 || response.status >= 300) {
        // Ports may expose raw status codes; drain the body before releasing this request.
        for await (const _chunk of response.body) signal.throwIfAborted();
        throw deepSeekToolHttpError(operation, response.status);
      }
    } catch (cause) {
      signal.throwIfAborted();
      const status =
        cause && typeof cause === "object" && "status" in cause
          ? cause.status
          : undefined;
      if (cause instanceof LlmProxyError || typeof status !== "number")
        throw cause;
      const error = deepSeekToolHttpError(operation, status);
      await ports.keys.reportFailure(profile.id, key, error, {
        allowAutoDisable: status === 401,
        countTowardThreshold: status === 401,
        forceBroken: status === 401,
        treatRateLimitAsImmediateBreak: false,
      });
      throw error;
    }
    let size = 0;
    const source = response.body;
    const bounded = {
      ...response,
      body: (async function* () {
        for await (const chunk of source) {
          signal.throwIfAborted();
          size += chunk.byteLength;
          if (size > 8 * 1024 ** 2)
            throw new DeepSeekToolsError(
              "RESPONSE_LIMIT",
              "DeepSeek 返回内容过大，请缩小查询范围或尝试其他引擎"
            );
          yield chunk;
        }
      })(),
    };
    let data: unknown;
    try {
      data = await readWireResponseJson(bounded);
    } catch (cause) {
      signal.throwIfAborted();
      if (!(cause instanceof SyntaxError)) throw cause;
      throw new DeepSeekToolsError(
        "INVALID_RESPONSE",
        "DeepSeek 返回了无法解析的响应，请检查渠道地址"
      );
    }
    signal.throwIfAborted();
    await ports.keys.reportSuccess(profile.id, key);
    signal.throwIfAborted();
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new DeepSeekToolsError(
        "INVALID_RESPONSE",
        "DeepSeek 返回了无法解析的响应，请检查渠道地址"
      );
    return data as Record<string, unknown>;
  };
  return {
    fetch: (options: { url: string; timeout?: number; signal?: AbortSignal }) =>
      fetchDeepSeekTool(request, options),
    search: (options: DeepSeekSearchOptions) =>
      searchDeepSeekTool(request, options),
  };
}
