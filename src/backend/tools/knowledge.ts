// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import os from "node:os";
import { version } from "../../../package.json";
import { createKnowledgeApplication } from "../../tools/knowledge-base/core/application";
import { createKnowledgeResearch } from "../../tools/knowledge-base/core/research";
import { createKnowledgeReferenceService } from "../../tools/knowledge-base/core/reference";
import { createKnowledgeSearch } from "../../tools/knowledge-base/core/search";
import { KnowledgeAccessError } from "../../tools/knowledge-base/core/access";
import { knowledgeToolMethods } from "../../tools/knowledge-base/core/tool-methods";
import type {
  KnowledgeLibrary,
  KnowledgeChunk,
} from "../../tools/knowledge-base/types";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import type { ContextKnowledgePort } from "../../background-runtime/host/context-knowledge";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { createModuleLogger } from "../logging";
import { ToolRuntimeError, type ToolService } from "./types";
import type { JsonValue } from "../../shared/runtime/tools";
const logger = createModuleLogger("backend/knowledge");
export interface BackendKnowledgePorts {
  listLibraries(signal?: AbortSignal): Promise<KnowledgeLibrary[]>;
  invoke: ContextKnowledgePort;
  models(): Pick<ChannelModelServices, "createScope"> | undefined;
}
/** One admitted operation owns its model snapshot and cancellation, sharing the native index owner. */
export function createBackendKnowledgeScope(
  ports: BackendKnowledgePorts,
  ownerSignal: AbortSignal
) {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([ownerSignal, lifetime.signal]);
  let modelScope: ReturnType<ChannelModelServices["createScope"]> | undefined;
  const run = <T>(operation: () => T | Promise<T>) =>
    waitForOwnerOperation(operation, signal);
  const getModelScope = () => {
    if (!modelScope) {
      const models = ports.models();
      if (!models)
        throw new ToolRuntimeError(
          "MODEL_SERVICE_UNAVAILABLE",
          "Embedding 服务尚未连接，请重启应用后重试"
        );
      modelScope = models.createScope({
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
    }
    return modelScope;
  };
  const listLibraries = () => run(() => ports.listLibraries(signal));
  const search = createKnowledgeSearch({
    listKnowledgeLibraries: listLibraries,
    search: (request) =>
      run(() =>
        ports.invoke({ command: "knowledge_search", args: { request } }, signal)
      ),
    getProfiles: async () =>
      (await run(getModelScope))
        .getProfiles()
        .filter((profile) => profile.enabled),
    embed: async (profile, request) =>
      (await run(getModelScope)).sendEmbedding(profile.id, {
        ...request,
        signal,
      }),
    logger,
    signal,
  });
  const application = createKnowledgeApplication({
    listLibraries,
    listKnowledgeChunks: (libraryId, documentId) =>
      run(() =>
        ports.invoke<KnowledgeChunk[]>(
          {
            command: "knowledge_list_chunks",
            args: { libraryId, ...(documentId ? { documentId } : {}) },
          },
          signal
        )
      ),
    searchKnowledgeDetailed: search.searchKnowledgeDetailed,
  });
  let disposal: Promise<void> | undefined;
  return {
    ...application,
    ...createKnowledgeReferenceService({
      ...application,
      ...createKnowledgeResearch(application),
    }),
    dispose() {
      if (disposal) return disposal;
      lifetime.abort(new DOMException("知识库操作已释放", "AbortError"));
      return (disposal = Promise.resolve(modelScope).then(
        (scope) => scope?.dispose(),
        () => {}
      ));
    },
  };
}
export function createKnowledgeTool(ports: BackendKnowledgePorts): ToolService {
  return {
    id: "knowledge",
    name: "Knowledge",
    description: "发现、搜索和继续阅读当前 Agent 获授权的资料库。",
    methods: knowledgeToolMethods.map((metadata) => ({
      metadata,
      async invoke(args, context) {
        if (!context.agent)
          throw new ToolRuntimeError(
            "KNOWLEDGE_DISABLED",
            "Knowledge 工具需要已保存 Agent 的授权上下文"
          );
        const scope = createBackendKnowledgeScope(ports, context.signal);
        const applicationContext = {
          agentId: context.agent.id,
          access: context.agent.knowledgeAccess,
        };
        try {
          const result =
            metadata.name === "listLibraries"
              ? await scope.listKnowledgeForAgent(applicationContext)
              : metadata.name === "search"
                ? await scope.searchKnowledgeForAgent(
                    applicationContext,
                    scope.parseKnowledgeToolSearchRequest(args)
                  )
                : await scope.readKnowledgeForAgent(
                    applicationContext,
                    scope.parseKnowledgeToolReadRequest(args)
                  );
          context.signal.throwIfAborted();
          // Domain DTOs contain optional fields; the wire contract requires JSON values.
          const executionMetadata = Array.isArray(result)
            ? {
                agentId: applicationContext.agentId,
                sourceCount: result.length,
                sources: result.map((library) => ({
                  libraryId: library.id,
                  availability: library.availability,
                })),
              }
            : "hits" in result
              ? {
                  agentId: applicationContext.agentId,
                  requestedStrategy: result.requestedStrategy,
                  actualStrategies: result.traces.map((trace) => ({
                    libraryIds: trace.libraryIds,
                    strategy: trace.actualStrategy,
                    degradationReason: trace.degradationReason,
                  })),
                  resultCount: result.hits.length,
                  sources: result.hits.map((hit) => ({
                    libraryId: hit.libraryId,
                    documentId: hit.documentId,
                    chunkId: hit.chunkId,
                    sourcePath: hit.sourcePath,
                    chunkIndex: hit.chunkIndex,
                  })),
                }
              : {
                  agentId: applicationContext.agentId,
                  resultCount: result.chunks.length,
                  sources: result.chunks.map((chunk) => ({
                    libraryId: chunk.libraryId,
                    documentId: chunk.documentId,
                    chunkId: chunk.chunkId,
                    sourcePath: chunk.sourcePath,
                    chunkIndex: chunk.chunkIndex,
                  })),
                };
          return JSON.parse(
            JSON.stringify({ result, executionMetadata })
          ) as JsonValue;
        } catch (error) {
          context.signal.throwIfAborted();
          if (error instanceof KnowledgeAccessError)
            throw new ToolRuntimeError(error.code, error.message);
          throw error;
        } finally {
          await scope.dispose();
        }
      },
    })),
  };
}
