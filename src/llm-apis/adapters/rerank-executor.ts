// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { executeRerankRequest, rerankAdapter } from "@aiohub/llm-core";
import type { LlmProfile } from "../../types/llm-profiles";
import type { LlmRequestOptions, LlmResponse } from "../types";
import type { ChatAdapterPorts } from "../execution/chatAdapterPorts";

export function getRerankInput(
  options: Pick<
    LlmRequestOptions,
    "rerankQuery" | "rerankDocuments" | "rerankTopN"
  >
): { query: string; documents: string[] } {
  const documents = (
    Array.isArray(options.rerankDocuments) ? options.rerankDocuments : undefined
  )?.map((document) =>
    typeof document === "string" ? document : document.text
  );
  if (
    typeof options.rerankQuery !== "string" ||
    !options.rerankQuery.trim() ||
    !documents?.length ||
    documents.some(
      (document) => typeof document !== "string" || !document.trim()
    )
  )
    throw new TypeError("重排请求需要查询文本和有效文档");
  if (
    options.rerankTopN !== undefined &&
    (!Number.isSafeInteger(options.rerankTopN) ||
      options.rerankTopN < 1 ||
      options.rerankTopN > documents.length)
  )
    throw new TypeError("重排结果数量需在文档数量范围内");
  return { query: options.rerankQuery, documents };
}

/** Shared rerank wire execution for desktop Worker and browser transports. */
export async function executeRerank(
  profile: LlmProfile,
  options: LlmRequestOptions,
  ports: ChatAdapterPorts
): Promise<LlmResponse> {
  const { query, documents } = getRerankInput(options);
  const requestId = options.requestId ?? crypto.randomUUID();
  const rerank = await executeRerankRequest({
    adapter: rerankAdapter,
    profile: {
      provider: profile.type,
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKeys[0],
      headers: ports.resolveCustomHeaders?.(profile.customHeaders),
      endpoints: profile.customEndpoints,
    },
    request: {
      model: options.modelId,
      query,
      documents,
      topN: options.rerankTopN,
      requestId,
    },
    transport: ports.transport,
    transportOptions: {
      requestId,
      signal: options.signal,
      timeoutMs: options.timeout,
      observer: options.transportObserver,
      network: {
        strategy: options.forceProxy ? "proxy" : profile.networkStrategy,
        relaxInvalidCerts: options.relaxIdCerts ?? profile.relaxIdCerts,
        http1Only: options.http1Only ?? profile.http1Only,
      },
    },
  });
  if (rerank.results.length > (options.rerankTopN ?? documents.length))
    throw new Error("重排服务返回的结果数量超过请求范围");
  const indices = new Set<number>();
  if (!rerank.results.length) throw new Error("重排服务未返回排序结果");
  for (const result of rerank.results) {
    if (
      !Number.isInteger(result.index) ||
      result.index < 0 ||
      result.index >= documents.length ||
      !Number.isFinite(result.relevanceScore) ||
      indices.has(result.index)
    )
      throw new Error("重排服务返回了无效的排序结果");
    indices.add(result.index);
  }
  const totalTokens = rerank.usage?.totalTokens;
  return {
    content: `返回 ${rerank.results.length} 条排序结果`,
    rerank,
    usage:
      totalTokens === undefined
        ? undefined
        : { promptTokens: totalTokens, completionTokens: 0, totalTokens },
  };
}
