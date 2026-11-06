// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { readWireResponseJson } from "@aiohub/llm-core";
import type { ChatAdapterPorts } from "../../execution/chatAdapterPorts";
import type { LlmProfile } from "../../../types/llm-profiles";
import type { LlmResponse, MediaGenerationOptions } from "../../types";
import type { CoverPreprocessResponse } from "./types";
import {
  buildMinimaxMusicUrl,
  ensureMinimaxSuccess,
  MINIMAX_MUSIC_PATHS,
  validateCoverInput,
} from "./protocol";

/** Auxiliary calls share the selected member, task deadline and diagnostic transport. */
export async function sendMinimaxOperation<
  T extends { base_resp?: { status_code?: number; status_msg?: string } },
>(
  profile: LlmProfile,
  options: MediaGenerationOptions,
  ports: ChatAdapterPorts,
  endpoint: string,
  body: object
): Promise<T> {
  const response = await ports.transport.send(
    {
      url: buildMinimaxMusicUrl(profile.baseUrl, endpoint),
      method: "POST",
      streaming: false,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${profile.apiKeys?.[0] ?? ""}`,
        ...(options.requestId ? { "X-Request-ID": options.requestId } : {}),
        ...ports.resolveCustomHeaders(profile.customHeaders),
      },
      body: { kind: "json", value: JSON.parse(JSON.stringify(body)) },
    },
    {
      requestId: options.requestId ?? crypto.randomUUID(),
      signal: options.signal,
      timeoutMs: options.timeout,
      observer: options.transportObserver,
      network: {
        strategy: options.forceProxy ? "proxy" : options.networkStrategy,
        relaxInvalidCerts: options.relaxIdCerts,
        http1Only: options.http1Only,
      },
    }
  );
  const result = (await readWireResponseJson(response)) as T;
  if (!result || typeof result !== "object" || Array.isArray(result))
    throw Error("MiniMax 返回的音乐响应格式无效");
  ensureMinimaxSuccess(result, "音乐处理失败");
  return result;
}
export async function preprocessCover(
  profile: LlmProfile,
  options: MediaGenerationOptions,
  ports: ChatAdapterPorts
): Promise<LlmResponse> {
  if (!/^music-cover(?:-free)?$/.test(options.modelId))
    throw Error("翻唱预处理需要选择 MiniMax 翻唱模型");
  const source = validateCoverInput(options);
  const result = await sendMinimaxOperation<CoverPreprocessResponse>(
    profile,
    options,
    ports,
    MINIMAX_MUSIC_PATHS.coverPreprocess,
    { model: options.modelId, ...source }
  );
  options.onMediaProgress?.({
    status: "finishing",
    statusText: "参考音频预处理完成",
  });
  if (
    typeof result.cover_feature_id !== "string" ||
    !result.cover_feature_id.trim()
  )
    throw Error("MiniMax 前处理响应缺少 cover_feature_id");
  return { content: "参考音频预处理完成", musicCoverPreprocess: result };
}
