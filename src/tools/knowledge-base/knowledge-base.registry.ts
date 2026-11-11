import { knowledgeToolMethods } from "../../shared/knowledge/tool-methods";
import type {
  ServiceMetadata,
  ToolContext,
  ToolMethodResult,
  ToolRegistry,
} from "@/services/types";
import { KnowledgeAccessError } from "./services/access";
import { initializeRecallMigrationFlow } from "./migration";
import {
  listKnowledgeForAgent,
  parseKnowledgeToolReadRequest,
  parseKnowledgeToolSearchRequest,
  readKnowledgeForAgent,
  resolveKnowledgeApplicationContext,
  searchKnowledgeForAgent,
} from "./services/application";
import {
  createKnowledgeResearchTask,
  parseKnowledgeResearchRequest,
} from "./services/research";
import type { KnowledgeResearchTask } from "./services/research";
import type {
  KnowledgeLibrarySummary,
  KnowledgeToolReadResponse,
  KnowledgeToolSearchResponse,
} from "../../shared/knowledge/types";

const knowledgeRegistry: ToolRegistry = {
  id: "knowledge",
  name: "Knowledge",
  description:
    "发现、搜索和继续阅读当前 Agent 获授权的资料库。资料授权不会自动触发查询。",

  async initialize(): Promise<void> {
    await initializeRecallMigrationFlow();
  },

  getMetadata(): ServiceMetadata {
    return {
      methods: [
        ...knowledgeToolMethods,
        {
          name: "research",
          displayName: "研究资料库",
          description:
            "创建带轮次、工具调用数、证据字符预算和可取消进度的多轮研究任务；结果保留引用、空缺、冲突和终止原因。",
          parameters: [
            {
              name: "question",
              type: "string",
              description: "研究问题",
              required: true,
              uiHint: "textarea",
            },
            {
              name: "libraryIds",
              type: "string[]",
              description: "稳定资料库 ID；省略时遵守 allowSearchAll",
              required: false,
            },
            {
              name: "maxRounds",
              type: "number",
              description: "最大研究轮次，1 到 8",
              required: false,
              defaultValue: 3,
            },
            {
              name: "maxToolCalls",
              type: "number",
              description: "最大 search/read 调用数，1 到 40",
              required: false,
              defaultValue: 12,
            },
            {
              name: "evidenceBudget",
              type: "number",
              description: "证据字符预算，1000 到 100000",
              required: false,
              defaultValue: 24000,
            },
            {
              name: "output",
              type: "string",
              description: "brief、report 或 comparison",
              required: false,
              defaultValue: "report",
            },
          ],
          returnType: "Promise<KnowledgeResearchTask>",
          agentCallable: true,
        },
      ],
    };
  },

  async listLibraries(
    _args: Record<string, unknown>,
    context?: ToolContext
  ): Promise<ToolMethodResult<{ libraries: KnowledgeLibrarySummary[] }>> {
    const applicationContext = resolveKnowledgeApplicationContext(context);
    const libraries = await listKnowledgeForAgent(applicationContext);
    return {
      result: { libraries },
      executionMetadata: {
        agentId: applicationContext.agentId,
        sourceCount: libraries.length,
        sources: libraries.map((library) => ({
          libraryId: library.id,
          availability: library.availability,
        })),
      },
    };
  },

  async search(
    args: Record<string, unknown>,
    context?: ToolContext
  ): Promise<ToolMethodResult<KnowledgeToolSearchResponse>> {
    const applicationContext = resolveKnowledgeApplicationContext(context);
    const response = await searchKnowledgeForAgent(
      applicationContext,
      parseKnowledgeToolSearchRequest(args)
    );
    return {
      result: response,
      executionMetadata: {
        agentId: applicationContext.agentId,
        requestedStrategy: response.requestedStrategy,
        actualStrategies: response.traces.map((trace) => ({
          libraryIds: trace.libraryIds,
          strategy: trace.actualStrategy,
          degradationReason: trace.degradationReason,
        })),
        resultCount: response.hits.length,
        sources: response.hits.map((hit) => ({
          libraryId: hit.libraryId,
          documentId: hit.documentId,
          chunkId: hit.chunkId,
          sourcePath: hit.sourcePath,
          chunkIndex: hit.chunkIndex,
        })),
      },
    };
  },

  async read(
    args: Record<string, unknown>,
    context?: ToolContext
  ): Promise<ToolMethodResult<KnowledgeToolReadResponse>> {
    const applicationContext = resolveKnowledgeApplicationContext(context);
    const response = await readKnowledgeForAgent(
      applicationContext,
      parseKnowledgeToolReadRequest(args)
    );
    return {
      result: response,
      executionMetadata: {
        agentId: applicationContext.agentId,
        resultCount: response.chunks.length,
        sources: response.chunks.map((chunk) => ({
          libraryId: chunk.libraryId,
          documentId: chunk.documentId,
          chunkId: chunk.chunkId,
          sourcePath: chunk.sourcePath,
          chunkIndex: chunk.chunkIndex,
        })),
      },
    };
  },

  async research(
    args: Record<string, unknown>,
    context?: ToolContext
  ): Promise<ToolMethodResult<KnowledgeResearchTask>> {
    const applicationContext = resolveKnowledgeApplicationContext(context);
    if (!applicationContext.access.allowResearch) {
      throw new KnowledgeAccessError(
        "RESEARCH_FORBIDDEN",
        "当前 Agent 未获授权启动 Knowledge 研究任务"
      );
    }
    const request = parseKnowledgeResearchRequest(args);
    const handle = createKnowledgeResearchTask(applicationContext, request);
    const task = await handle.task;
    return {
      result: task,
      executionMetadata: {
        agentId: applicationContext.agentId,
        taskId: task.id,
        status: task.status,
        terminationReason: task.result?.terminationReason,
        resultCount: task.result?.citations.length ?? 0,
        sources:
          task.result?.citations.map((citation) => ({
            libraryId: citation.libraryId,
            documentId: citation.documentId,
            chunkId: citation.chunkId,
            sourcePath: citation.sourcePath,
            chunkIndex: citation.chunkIndex,
          })) ?? [],
      },
    };
  },
};

export default knowledgeRegistry;
