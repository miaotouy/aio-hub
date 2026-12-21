// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ContextKnowledgeRequest } from "../../../background-runtime/host/context-knowledge";
import { afterEach, expect, it, vi } from "vitest";
import { createKnowledgeTool, type BackendKnowledgePorts } from "../knowledge";
import { createToolFixture, until, deferred } from "./fixture";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";
import type {
  KnowledgeChunk,
  KnowledgeLibrary,
  KnowledgeResult,
} from "../../../shared/knowledge/types";
import type {
  ToolArguments,
  ToolTaskCommand,
} from "../../../shared/runtime/tools";
const owners: ReturnType<typeof createToolFixture>[] = [];
afterEach(async () => {
  for (const owner of owners.splice(0)) {
    await owner.runtime.shutdown();
    await owner.registry.shutdown();
  }
});
const library = (id: string): KnowledgeLibrary =>
  ({
    id,
    name: id,
    documentCount: 1,
    activeEmbeddingSpaceId: "",
  }) as KnowledgeLibrary;
const chunk = (index: number): KnowledgeChunk => ({
  id: "chunk-" + index,
  libraryId: "allowed",
  documentId: "doc",
  sourcePath: "guide.md",
  title: "Guide",
  chunkIndex: index,
  content: "Saved fact " + index,
  checksum: "sum",
  startOffset: index * 20,
  endOffset: index * 20 + 12,
});
const source = (index: number) => ({
  libraryId: "allowed",
  documentId: "doc",
  chunkId: "chunk-" + index,
  sourcePath: "guide.md",
  chunkIndex: index,
});
function fixture(options: Partial<BackendKnowledgePorts> = {}) {
  const calls = vi.fn(async () => []);
  const ports: BackendKnowledgePorts = {
    listLibraries: async () => [library("allowed"), library("private")],
    invoke: calls as BackendKnowledgePorts["invoke"],
    models: () => undefined,
    ...options,
  };
  const owner = createToolFixture(createKnowledgeTool(ports));
  owners.push(owner);
  const agent = owner.saveAgent({
    knowledgeAccess: {
      enabled: true,
      allowedLibraryIds: ["allowed"],
      allowSearchAll: true,
      allowDocumentRead: true,
      allowResearch: false,
    },
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      toolToggles: { knowledge: true },
      defaultAutoApprove: true,
    },
  });
  const command = (
    method: string,
    args: ToolArguments = {}
  ): ToolTaskCommand & { agent: { id: string } } => ({
    operationId: crypto.randomUUID(),
    toolId: "knowledge",
    method,
    args,
    agent: { id: agent.id },
  });
  const execute = async (method: string, args: ToolArguments = {}) => {
    const receipt = await owner.client.submitAgent(command(method, args));
    return until(
      async () => (await owner.client.read(receipt.id)).snapshot,
      (t) => ["completed", "failed", "cancelled"].includes(t.status)
    );
  };
  return { ...owner, ports, calls, agent, command, execute };
}
it("applies accepted Agent scope to native search and bounded read, with durable source metadata", async () => {
  const native = vi.fn(async (request: ContextKnowledgeRequest) =>
    request.command === "knowledge_list_chunks"
      ? [chunk(0), chunk(1), chunk(2)]
      : ([
          {
            sourceType: "knowledge",
            libraryId: "allowed",
            libraryName: "allowed",
            documentId: "doc",
            chunkId: "chunk-1",
            chunkIndex: 1,
            title: "Guide",
            sourcePath: "guide.md",
            tags: [],
            content: "Saved fact 1".repeat(100),
            score: 3,
            signals: [],
          },
        ] as KnowledgeResult[])
  );
  const owner = fixture({ invoke: native as BackendKnowledgePorts["invoke"] });
  await owner.ready;
  const discovery = await owner.discovery.createScope({ id: owner.agent.id });
  const [tool] = discovery.getToolDefinitions({
    includeToolIds: ["knowledge"],
  });
  expect(tool.methods.map(({ name }) => name)).toEqual(
    expect.arrayContaining(["listLibraries", "read", "search"])
  );

  owner.saveAgent({
    ...owner.agent,
    knowledgeAccess: {
      ...owner.agent.knowledgeAccess!,
      allowedLibraryIds: ["allowed", "deleted"],
    },
  });
  const directory = await owner.execute("listLibraries");
  expect(directory.status).toBe("completed");
  expect(directory.result).toMatchObject({
    result: [
      { id: "allowed", availability: "available" },
      { id: "deleted", availability: "deleted" },
    ],
    executionMetadata: {
      agentId: owner.agent.id,
      sourceCount: 2,
      sources: [
        { libraryId: "allowed", availability: "available" },
        { libraryId: "deleted", availability: "deleted" },
      ],
    },
  });
  owner.saveAgent(owner.agent);
  const search = await owner.execute("search", {
    query: "fact",
    strategy: "keyword",
    maxChars: 1000,
  });
  expect(search.status).toBe("completed");
  expect(search.result).toMatchObject({
    result: {
      hits: [
        {
          libraryId: "allowed",
          snippet: "Saved fact 1".repeat(100).slice(0, 1000),
        },
      ],
      truncated: true,
    },
    executionMetadata: {
      agentId: owner.agent.id,
      requestedStrategy: "keyword",
      actualStrategies: [{ libraryIds: ["allowed"], strategy: "keyword" }],
      resultCount: 1,
      sources: [source(1)],
    },
  });
  expect(native).toHaveBeenCalledWith(
    expect.objectContaining({
      command: "knowledge_search",
      args: {
        request: expect.objectContaining({
          libraryIds: ["allowed"],
          strategy: "keyword",
        }),
      },
    }),
    expect.any(AbortSignal)
  );
  const read = await owner.execute("read", {
    libraryId: "allowed",
    documentId: "doc",
    chunkIndex: 1,
    neighborCount: 1,
    maxChars: 15,
  });
  expect(read.status).toBe("completed");
  expect(read.result).toMatchObject({
    result: {
      chunks: [{ content: "Saved fact 0" }, { content: "Sav" }],
      truncated: true,
    },
    executionMetadata: {
      agentId: owner.agent.id,
      resultCount: 2,
      sources: [source(0), source(1)],
    },
  });
  native.mockClear();
  expect(
    await owner.execute("search", {
      query: "secret",
      libraryIds: ["private"],
      strategy: "keyword",
    })
  ).toMatchObject({
    status: "failed",
    error: { code: "LIBRARY_UNAUTHORIZED" },
  });
  expect(native).not.toHaveBeenCalled();
  owner.saveAgent({
    ...owner.agent,
    knowledgeAccess: {
      ...owner.agent.knowledgeAccess!,
      allowDocumentRead: false,
    },
  });
  expect(
    await owner.execute("read", {
      libraryId: "allowed",
      chunkId: "chunk-1",
      maxChars: 5,
    })
  ).toMatchObject({
    status: "failed",
    error: { code: "DOCUMENT_READ_FORBIDDEN" },
  });
});
it("routes each authorized library to its saved space or keyword fallback, with strict semantic errors", async () => {
  const dispose = vi.fn(async () => {}),
    sendEmbedding = vi.fn(async () => ({ data: [{ embedding: [1, 0, 0] }] }));
  let canonicalId = "fixture/embedding";
  const createScope = vi.fn(async () => ({
    getProfiles: () => [
      {
        id: "profile",
        enabled: true,
        models: [
          { id: "embed", modelIdentity: { canonicalId, source: "user" } },
        ],
      },
    ],
    sendEmbedding,
    dispose,
  }));
  const semantic = {
    ...library("allowed"),
    activeEmbeddingSpaceId: "space",
    embeddingRouteKey: "profile:embed",
    embeddingSpaceDescriptor: {
      model: { canonicalId: "fixture/embedding" },
      dimensions: 3,
      queryTaskType: "RETRIEVAL_QUERY",
      encodingFormat: "float",
    },
  } as KnowledgeLibrary;
  const native = vi.fn(async (request: ContextKnowledgeRequest) => {
    if (request.command !== "knowledge_search") throw Error("Expected search");
    const libraryId = request.args.request.libraryIds[0];
    return [
      {
        ...source(0),
        sourceType: "knowledge",
        libraryId,
        libraryName: libraryId,
        chunkId: libraryId + "-chunk",
        title: "Guide",
        tags: [],
        content: "Saved fact from " + libraryId,
        score: libraryId === "allowed" ? 0.2 : 8.5,
        signals: [],
      },
    ] satisfies KnowledgeResult[];
  });
  const owner = fixture({
    listLibraries: async () => [
      semantic,
      library("keyword"),
      library("private"),
    ],
    invoke: native as BackendKnowledgePorts["invoke"],
    models: () =>
      ({ createScope }) as unknown as ReturnType<
        BackendKnowledgePorts["models"]
      >,
  });
  expect(
    await owner.execute("search", {
      query: "saved query",
      strategy: "semantic",
    })
  ).toMatchObject({
    status: "completed",
    result: { result: { traces: [{ actualStrategy: "semantic" }] } },
  });
  expect(sendEmbedding).toHaveBeenCalledWith(
    "profile",
    expect.objectContaining({
      modelId: "embed",
      input: "saved query",
      dimensions: 3,
      signal: expect.any(AbortSignal),
    })
  );
  expect(dispose).toHaveBeenCalledTimes(1);
  canonicalId = "fixture/other";
  sendEmbedding.mockClear();
  native.mockClear();
  expect(
    await owner.execute("search", {
      query: "wrong identity",
      strategy: "semantic",
    })
  ).toMatchObject({ status: "failed" });
  expect(sendEmbedding).not.toHaveBeenCalled();
  expect(native).not.toHaveBeenCalled();
  canonicalId = "fixture/embedding";
  sendEmbedding.mockResolvedValueOnce({ data: [{ embedding: [1, 0] }] });
  native.mockClear();
  expect(
    await owner.execute("search", {
      query: "wrong dimensions",
      strategy: "semantic",
    })
  ).toMatchObject({ status: "failed" });
  expect(native).not.toHaveBeenCalled();
  sendEmbedding.mockRejectedValueOnce(Error("provider unavailable"));
  expect(
    await owner.execute("search", { query: "fallback", strategy: "auto" })
  ).toMatchObject({
    status: "completed",
    result: {
      result: {
        traces: [
          {
            actualStrategy: "keyword",
            degradationReason: "provider unavailable",
          },
        ],
      },
    },
  });
  expect(dispose).toHaveBeenCalledTimes(4);

  owner.saveAgent({
    ...owner.agent,
    knowledgeAccess: {
      ...owner.agent.knowledgeAccess!,
      allowedLibraryIds: ["allowed", "keyword"],
    },
  });
  native.mockClear();
  sendEmbedding.mockClear();
  const result = await owner.execute("search", { query: "Saved fact" });
  expect(result).toMatchObject({
    status: "completed",
    result: {
      result: {
        hits: [
          { libraryId: "allowed", snippet: "Saved fact from allowed" },
          { libraryId: "keyword", snippet: "Saved fact from keyword" },
        ],
      },
      executionMetadata: {
        requestedStrategy: "auto",
        actualStrategies: [
          { libraryIds: ["allowed"], strategy: "hybrid" },
          {
            libraryIds: ["keyword"],
            strategy: "keyword",
            degradationReason: expect.stringContaining("尚未建立语义索引"),
          },
        ],
      },
    },
  });
  expect(native).toHaveBeenCalledTimes(2);
  expect(native).toHaveBeenNthCalledWith(
    1,
    {
      command: "knowledge_search",
      args: {
        request: expect.objectContaining({
          query: "Saved fact",
          libraryIds: ["allowed"],
          strategy: "auto",
          queryVector: [1, 0, 0],
          spaceId: "space",
        }),
      },
    },
    expect.any(AbortSignal)
  );
  expect(native).toHaveBeenNthCalledWith(
    2,
    {
      command: "knowledge_search",
      args: {
        request: {
          query: "Saved fact",
          libraryIds: ["keyword"],
          strategy: "keyword",
          limit: 16,
          minScore: 0,
        },
      },
    },
    expect.any(AbortSignal)
  );
  expect(sendEmbedding).toHaveBeenCalledTimes(1);
});
it("cancels one pending native read without falling back or blocking a separate task", async () => {
  const started = deferred();
  const held = deferred();
  try {
    const native = vi.fn(async (request: ContextKnowledgeRequest) => {
      if (
        request.command === "knowledge_search" &&
        request.args.request.query === "slow"
      ) {
        started.resolve();
        await held.promise;
        return [];
      }
      return [];
    });
    const owner = fixture({
      invoke: native as BackendKnowledgePorts["invoke"],
    });
    const receipt = await owner.client.submitAgent(
      owner.command("search", { query: "slow", strategy: "keyword" })
    );
    await started.promise;
    await owner.client.cancel(receipt.id);
    expect(
      await until(
        async () => (await owner.client.read(receipt.id)).snapshot,
        (t) => t.status === "cancelled"
      )
    ).toMatchObject({ status: "cancelled" });
    expect(
      await owner.execute("search", { query: "fast", strategy: "keyword" })
    ).toMatchObject({ status: "completed" });
    expect(native).toHaveBeenCalledTimes(2);
    let closed = false;
    const closing = owner.runtime.shutdown().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    held.resolve();
    await closing;
  } finally {
    held.resolve();
  }
});
