import { describe, expect, it, vi } from "vitest";
import { createKnowledgeResearch } from "./research";
import { KnowledgeAccessError } from "../../shared/knowledge/access";

const context = {
  agentId: "agent-a",
  access: {
    enabled: true,
    allowedLibraryIds: ["library-a"],
    allowSearchAll: true,
    allowDocumentRead: true,
    allowResearch: true,
  },
};
const fact = {
  libraryId: "library-a",
  documentId: "doc-a",
  chunkId: "chunk-a",
  chunkIndex: 0,
  title: "事实",
  sourcePath: "C:/facts.md",
  snippet: "已收集的事实证据",
  score: 1,
  rankScore: 1,
  signals: [],
};
const authorizeKnowledgeLibraryScope = vi.fn();
const searchKnowledgeForAgent = vi.fn();
const readKnowledgeForAgent = vi.fn();

const { runKnowledgeResearch } = createKnowledgeResearch({
  authorizeKnowledgeLibraryScope,
  searchKnowledgeForAgent,
  readKnowledgeForAgent,
});

describe("knowledge research", () => {
  it("preserves the collected citation when cancelled during a read", async () => {
    authorizeKnowledgeLibraryScope.mockResolvedValue(["library-a"]);
    searchKnowledgeForAgent.mockResolvedValueOnce({
      hits: [fact],
    });
    const controller = new AbortController();
    readKnowledgeForAgent.mockImplementationOnce(() => {
      queueMicrotask(() => controller.abort());
      return Promise.resolve({ chunks: [] });
    });
    const result = await runKnowledgeResearch(
      context,
      { question: "查找事实", maxRounds: 1, timeoutMs: 1000 },
      { signal: controller.signal }
    );
    expect(result.terminationReason).toBe("cancelled");
    expect(result.citations).toMatchObject([
      { chunkId: fact.chunkId, excerpt: fact.snippet },
    ]);
  });

  it("retains evidence and failure stage after a later search fails", async () => {
    authorizeKnowledgeLibraryScope.mockResolvedValue(["library-a"]);
    searchKnowledgeForAgent
      .mockResolvedValueOnce({
        query: "先查事实；再查冲突",
        requestedStrategy: "auto",
        traces: [],
        hits: [fact],
        totalCandidates: 1,
        truncated: false,
      })
      .mockRejectedValueOnce(new Error("第二轮检索失败"));
    readKnowledgeForAgent.mockResolvedValue({
      libraryId: "library-a",
      documentId: "doc-a",
      sourcePath: "C:/facts.md",
      title: "事实",
      chunks: [],
      truncated: false,
    });
    const result = await runKnowledgeResearch(context, {
      question: "先查事实；再查冲突",
      maxRounds: 2,
      maxToolCalls: 6,
      evidenceBudget: 2000,
    });
    expect(result.terminationReason).toBe("failed");
    expect(result.failureStage).toBe("search");
    expect(result.citations).toHaveLength(1);
    expect(result.gaps).toContain("search 阶段失败：第二轮检索失败");
  });

  it("enforces a deadline around a pending tool call", async () => {
    authorizeKnowledgeLibraryScope.mockResolvedValue(["library-a"]);
    searchKnowledgeForAgent.mockReturnValue(new Promise(() => undefined));
    const result = await runKnowledgeResearch(context, {
      question: "超时研究",
      maxRounds: 1,
      timeoutMs: 5,
    });
    expect(result.terminationReason).toBe("timeout");
    expect(result.citations).toEqual([]);
  });

  it("does not turn permission failures into a research result", async () => {
    authorizeKnowledgeLibraryScope.mockRejectedValueOnce(
      new KnowledgeAccessError("LIBRARY_UNAUTHORIZED", "没有资料库权限")
    );
    await expect(
      runKnowledgeResearch(context, { question: "越权研究" })
    ).rejects.toMatchObject({ code: "LIBRARY_UNAUTHORIZED" });
  });

  it("flags explicit positive and negative evidence as a potential conflict", async () => {
    authorizeKnowledgeLibraryScope.mockResolvedValue(["library-a"]);
    searchKnowledgeForAgent.mockResolvedValue({
      query: "离线运行",
      requestedStrategy: "auto",
      traces: [],
      hits: [
        {
          libraryId: "library-a",
          documentId: "doc-a",
          chunkId: "p",
          chunkIndex: 0,
          title: "运行限制",
          sourcePath: "C:/a.md",
          snippet: "支持离线运行",
          score: 1,
          rankScore: 1,
          signals: [],
        },
        {
          libraryId: "library-a",
          documentId: "doc-a",
          chunkId: "n",
          chunkIndex: 1,
          title: "运行限制",
          sourcePath: "C:/a.md",
          snippet: "不支持离线运行",
          score: 0.9,
          rankScore: 0.9,
          signals: [],
        },
      ],
      totalCandidates: 2,
      truncated: false,
    });
    readKnowledgeForAgent.mockResolvedValue({
      libraryId: "library-a",
      documentId: "doc-a",
      sourcePath: "C:/a.md",
      title: "运行限制",
      chunks: [],
      truncated: false,
    });
    const result = await runKnowledgeResearch(context, {
      question: "离线运行",
      maxRounds: 1,
      maxToolCalls: 6,
      evidenceBudget: 2000,
    });
    expect(result.conflicts).toContain("《运行限制》存在互相否定的证据片段");
  });
});
