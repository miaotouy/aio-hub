// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { waitForKeyOperation } from "../../configuration/keyOperation";
import type { LlmProfile } from "@/types/llm-profiles";
import { useLlmKeyManager } from "@/composables/useLlmKeyManager";
import { fetchWithTimeout } from "@/llm-apis/common";
import { buildOpenAiHeaders } from "../openai/utils";

import {
  buildDeepSeekToolUrl,
  deepSeekToolHttpError,
  DeepSeekToolsError,
  searchDeepSeekTool,
  fetchDeepSeekTool,
  type DeepSeekSearchOptions,
} from "./tool-protocol";
export * from "./tool-protocol";

async function requestTool(
  profile: LlmProfile,
  operation: "search" | "fetch",
  body: Record<string, unknown>,
  options: { timeout?: number; signal?: AbortSignal }
) {
  if (!profile.enabled)
    throw new DeepSeekToolsError(
      "PROFILE_DISABLED",
      "所选 DeepSeek 渠道已停用，请在配置渠道中启用"
    );
  const keyManager = useLlmKeyManager();
  await keyManager.ensureLoaded();
  const key = await waitForKeyOperation(
    () => keyManager.pickKey(profile),
    options.signal
  );
  options.signal?.throwIfAborted();
  if (!key)
    throw new DeepSeekToolsError(
      "MISSING_API_KEY",
      "请在配置渠道中填写所选 DeepSeek 渠道的 API Key"
    );
  const endpoint = buildDeepSeekToolUrl(profile.baseUrl, operation);
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: {
        ...buildOpenAiHeaders({ ...profile, apiKeys: [key.trim()] }),
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(body),
      networkStrategy: profile.networkStrategy,
      relaxIdCerts: profile.relaxIdCerts,
      http1Only: profile.http1Only,
      isStreaming: false,
      proxyBodyKind: "raw",
      requestKind: "tool",
    },
    options.timeout ?? 20000,
    options.signal
  );
  if (!response.ok) {
    const status = response.status;
    const error = deepSeekToolHttpError(operation, status);
    // Search/Fetch 的 429 按账号限流，轮换 Key 无法增加额度。
    await keyManager.reportFailure(profile.id, key, error, {
      allowAutoDisable: status === 401,
      countTowardThreshold: status === 401,
      forceBroken: status === 401,
      treatRateLimitAsImmediateBreak: false,
    });
    throw error;
  }
  await keyManager.reportSuccess(profile.id, key);
  try {
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new Error();
    return data as Record<string, unknown>;
  } catch {
    throw new DeepSeekToolsError(
      "INVALID_RESPONSE",
      "DeepSeek 返回了无法解析的响应，请检查渠道地址"
    );
  }
}

export function callDeepSeekSearchApi(
  profile: LlmProfile,
  options: DeepSeekSearchOptions
) {
  return searchDeepSeekTool(
    (operation, body, request) =>
      requestTool(profile, operation, body, request),
    options
  );
}
export function callDeepSeekFetchApi(
  profile: LlmProfile,
  options: { url: string; timeout?: number; signal?: AbortSignal }
) {
  return fetchDeepSeekTool(
    (operation, body, request) =>
      requestTool(profile, operation, body, request),
    options
  );
}
