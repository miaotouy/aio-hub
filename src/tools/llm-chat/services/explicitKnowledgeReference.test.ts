import { textMessageParts } from "../../../shared/chat/content";
import { describe, expect, it } from "vitest";
import type {
  KnowledgeReference,
  KnowledgeToolSearchResponse,
} from "@/shared/knowledge/types";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type { ChatSessionDetail } from "../../../shared/chat/session";
import {
  completeExplicitKnowledgeToolEvent,
  completeExplicitKnowledgeResearchEvent,
  createExplicitKnowledgeToolEvent,
  failExplicitKnowledgeToolEvent,
} from "../../../backend/chat/execution/explicit-knowledge-reference";

function node(
  id: string,
  role: ChatMessageNode["role"],
  parentId: string | null
): ChatMessageNode {
  return {
    id,
    parentId,
    childrenIds: [],
    content: textMessageParts(role === "user" ? "问题" : ""),
    role,
    status: role === "assistant" ? "generating" : "complete",
  };
}

const reference: KnowledgeReference = {
  schemaVersion: 1,
  type: "knowledge",
  libraryIds: ["library-a"],
  mode: "search",
  libraries: [{ id: "library-a", name: "资料 A", availability: "available" }],
};

function setup() {
  const userNode = node("user-a", "user", "root");
  const assistantNode = node("assistant-a", "assistant", userNode.id);
  userNode.childrenIds.push(assistantNode.id);
  const session = {
    id: "session-a",
    updatedAt: "2026-07-18T00:00:00.000Z",
    nodes: {
      [userNode.id]: userNode,
      [assistantNode.id]: assistantNode,
    },
    rootNodeId: "root",
    activeLeafId: assistantNode.id,
    history: [],
    historyIndex: -1,
  } satisfies ChatSessionDetail;
  let sequence = 0;
  const nodeManager = {
    createNode: (config: any) => ({
      id: "tool-" + ++sequence,
      parentId: config.parentId,
      childrenIds: [],
      content: config.content,
      role: config.role,
      status: config.status,
      metadata: config.metadata,
    }),
    addNodeToSession: (target: ChatSessionDetail, child: ChatMessageNode) => {
      target.nodes[child.id] = child;
      target.nodes[child.parentId!].childrenIds.push(child.id);
    },
  };
  return { session, userNode, assistantNode, nodeManager };
}

describe("explicit Knowledge tool event", () => {
  it("inserts a visible user -> tool -> assistant chain and round-trips the reference", () => {
    const { session, userNode, assistantNode, nodeManager } = setup();
    const event = createExplicitKnowledgeToolEvent(
      nodeManager,
      session,
      userNode,
      assistantNode,
      "agent-a",
      "问题",
      reference
    );

    expect(userNode.childrenIds).toEqual([event.toolNode.id]);
    expect(event.toolNode.childrenIds).toEqual([assistantNode.id]);
    expect(assistantNode.parentId).toBe(event.toolNode.id);
    expect(event.toolNode.metadata?.toolCalls?.[0]).toMatchObject({
      toolName: "knowledge.search",
      status: "executing",
    });
    expect(
      JSON.parse(JSON.stringify(session.nodes[userNode.id])).knowledgeReference
    ).toEqual(reference);
  });

  it("persists source linkage on success", () => {
    const { session, userNode, assistantNode, nodeManager } = setup();
    const event = createExplicitKnowledgeToolEvent(
      nodeManager,
      session,
      userNode,
      assistantNode,
      "agent-a",
      "问题",
      reference
    );
    const result = {
      query: "问题",
      requestedStrategy: "auto",
      traces: [],
      totalCandidates: 1,
      truncated: false,
      hits: [
        {
          libraryId: "library-a",
          documentId: "document-a",
          chunkId: "chunk-a",
          chunkIndex: 0,
          title: "文档 A",
          tags: [],
          sourcePath: "docs/a.md",
          snippet: "证据",
          score: 1,
          rankScore: 1,
          signals: [],
        },
      ],
    } satisfies KnowledgeToolSearchResponse;

    completeExplicitKnowledgeToolEvent(
      event,
      userNode,
      "问题",
      reference,
      result,
      "result",
      12
    );

    expect(event.toolNode.status).toBe("complete");
    expect(event.toolNode.metadata?.toolCalls?.[0]).toMatchObject({
      status: "success",
      resultMetadata: {
        userMessageId: userNode.id,
        resultCount: 1,
        sources: [{ chunkId: "chunk-a", sourcePath: "docs/a.md" }],
      },
    });
  });

  it("records a structured failure instead of continuing as ordinary text", () => {
    const { session, userNode, assistantNode, nodeManager } = setup();
    const event = createExplicitKnowledgeToolEvent(
      nodeManager,
      session,
      userNode,
      assistantNode,
      "agent-a",
      "问题",
      reference
    );

    failExplicitKnowledgeToolEvent(
      event,
      userNode,
      "问题",
      reference,
      "资料库不可用",
      "LIBRARY_UNAVAILABLE",
      8
    );

    expect(event.toolNode.metadata?.toolCalls?.[0]).toMatchObject({
      status: "error",
      resultMetadata: {
        userMessageId: userNode.id,
        failureType: "LIBRARY_UNAVAILABLE",
      },
    });
  });

  it.each([
    ["completed", "success", "complete"],
    ["budget", "success", "complete"],
    ["cancelled", "cancelled", "error"],
    ["failed", "error", "error"],
    ["timeout", "error", "error"],
  ] as const)(
    "records research termination %s while keeping citations",
    (terminationReason, status, nodeStatus) => {
      const { session, userNode, assistantNode, nodeManager } = setup();
      const researchReference = { ...reference, mode: "research" as const };
      const event = createExplicitKnowledgeToolEvent(
        nodeManager,
        session,
        userNode,
        assistantNode,
        "agent-a",
        "比较两份说明",
        researchReference
      );
      expect(event.toolNode.metadata?.toolCalls?.[0]).toMatchObject({
        toolName: "knowledge.research",
        status: "executing",
      });
      completeExplicitKnowledgeResearchEvent(
        event,
        userNode,
        "比较两份说明",
        researchReference,
        {
          question: "比较两份说明",
          output: "comparison",
          conclusion: "证据摘要",
          citations: [
            {
              libraryId: "library-a",
              documentId: "document-a",
              chunkId: "chunk-a",
              chunkIndex: 0,
              title: "文档 A",
              sourcePath: "docs/a.md",
              excerpt: "证据",
            },
          ],
          queries: [],
          libraries: ["library-a"],
          conflicts: [],
          gaps: [],
          uncertainties: [],
          rounds: 2,
          toolCalls: 3,
          evidenceChars: 20,
          durationMs: 12,
          terminationReason,
          ...(terminationReason === "failed"
            ? { failureStage: "search" as const }
            : {}),
        },
        "result",
        12
      );
      expect(event.toolNode.status).toBe(nodeStatus);
      expect(event.toolNode.metadata?.toolCalls?.[0]).toMatchObject({
        toolName: "knowledge.research",
        status,
        resultMetadata: {
          terminationReason,
          ...(terminationReason === "failed" ? { failureStage: "search" } : {}),
          rounds: 2,
          resultCount: 1,
          sources: [{ chunkId: "chunk-a", sourcePath: "docs/a.md" }],
        },
      });
    }
  );
});
