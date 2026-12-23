// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import type { BackendServices } from "../services";
import type { ChatPipelineScope } from "./pipeline-runtime";
import type { ChatGenerationSessionScope } from "./generation-session-runtime";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import type { KnowledgeReference } from "../../shared/knowledge/types";
import { normalizeAgentKnowledgeAccess } from "../../shared/agents/knowledge-access";
import {
  formatKnowledgeReferenceResult,
  formatKnowledgeResearchResult,
} from "../../shared/knowledge/reference";
import {
  createExplicitKnowledgeToolEvent,
  completeExplicitKnowledgeToolEvent,
  completeExplicitKnowledgeResearchEvent,
  failExplicitKnowledgeToolEvent,
} from "./execution/explicit-knowledge-reference";
import { executionNodes } from "./execution-nodes";
import { fail } from "./document";
const applicationContext = (pipeline: ChatPipelineScope) => ({
  agentId: pipeline.agent.id,
  access: normalizeAgentKnowledgeAccess(pipeline.agent.knowledgeAccess),
});
/** Validate saved authorization before acceptance; the accepted tool node makes later work observable. */
export async function prepareKnowledgeReference(
  backend: BackendServices,
  pipeline: ChatPipelineScope,
  session: SessionDocument,
  user: ChatMessageNode,
  assistant: ChatMessageNode,
  reference: KnowledgeReference,
  query: string
) {
  const scope = await backend.createKnowledgeScope(pipeline.signal);
  try {
    const validated = await scope.validateKnowledgeReferenceForAgent(
      applicationContext(pipeline),
      reference
    );
    pipeline.signal.throwIfAborted();
    const event = createExplicitKnowledgeToolEvent(
      executionNodes,
      session,
      user,
      assistant,
      pipeline.agent.id,
      query,
      validated
    );
    event.toolNode.status = "queued";
    event.toolNode.metadata!.toolCalls![0].status = "pending";
    event.toolNode.metadata = JSON.parse(
      JSON.stringify(event.toolNode.metadata)
    );
    return event.toolNode.id;
  } finally {
    await scope.dispose();
  }
}
/** Runs under the accepted generation, independently of renderer observation or transport lifetimes. */
export async function executeKnowledgeReferences(
  backend: BackendServices,
  pipeline: ChatPipelineScope,
  owner: ChatGenerationSessionScope
) {
  const ids = owner.snapshot.preparationNodeIds;
  if (!ids?.length) return;
  const scope = await backend.createKnowledgeScope(owner.signal);
  owner.defer(() => scope.dispose());
  try {
    for (const id of ids) {
      owner.signal.throwIfAborted();
      const tool = owner.session.nodes[id],
        userId = tool?.metadata?.knowledgeReferenceUserMessageId;
      const user =
        typeof userId === "string" ? owner.session.nodes[userId] : undefined;
      const reference = user?.knowledgeReference;
      if (!tool || !user || !reference)
        fail(
          "CHAT_KNOWLEDGE_SOURCE_CHANGED",
          "Knowledge 引用消息已变化，请重新发送"
        );
      const call = tool.metadata?.toolCalls?.[0];
      if (
        call?.toolName !== `knowledge.${reference.mode}` ||
        JSON.stringify(call.rawArgs?.libraryIds) !==
          JSON.stringify(reference.libraryIds)
      )
        fail(
          "CHAT_KNOWLEDGE_SOURCE_CHANGED",
          "Knowledge 引用已修改，请重新发起生成"
        );
      // The saved source can be edited while queued; recheck its authorization before work.
      await scope.validateKnowledgeReferenceForAgent(
        applicationContext(pipeline),
        reference
      );
      const query = String(
        tool.metadata?.toolCalls?.[0]?.rawArgs?.query ?? user.content
      );
      const event = {
        requestId: user.metadata!.knowledgeReferenceRequestId!,
        toolNode: tool,
      };
      const startedAt = Date.now(),
        publications: Promise<void>[] = [];
      const speedStart = performance.now();
      let status: "succeeded" | "failed" | "cancelled" = "succeeded";
      tool.status = "generating";
      call.status = "executing";
      call.startedAt = startedAt;
      await owner.persistSession(owner.session);
      try {
        if (reference.mode === "research") {
          const result = await scope.executeKnowledgeReferenceResearch(
            applicationContext(pipeline),
            query,
            reference,
            {
              signal: owner.signal,
              onProgress(progress) {
                if (owner.signal.aborted) return;
                tool.content = textMessageParts(
                  [
                    progress.message,
                    `轮次 ${progress.round}/${progress.maxRounds} · 调用 ${progress.toolCalls} · 证据 ${progress.evidenceChars} 字符`,
                  ].join("\n")
                );
                const publication = owner.replaceOutput(owner.session, [
                  tool.id,
                ]);
                publications.push(publication);
                void publication.catch(() => {});
              },
            }
          );
          await Promise.all(publications);
          owner.signal.throwIfAborted();
          completeExplicitKnowledgeResearchEvent(
            event,
            user,
            query,
            reference,
            result,
            formatKnowledgeResearchResult(result),
            Date.now() - startedAt
          );
        } else {
          const result = await scope.executeKnowledgeReferenceSearch(
            applicationContext(pipeline),
            query,
            reference
          );
          owner.signal.throwIfAborted();
          completeExplicitKnowledgeToolEvent(
            event,
            user,
            query,
            reference,
            result,
            formatKnowledgeReferenceResult(result),
            Date.now() - startedAt
          );
        }
        tool.metadata = JSON.parse(JSON.stringify(tool.metadata));
        await owner.replaceOutput(owner.session, [tool.id]);
      } catch (error) {
        status = owner.signal.aborted ? "cancelled" : "failed";
        owner.signal.throwIfAborted();
        const code =
          error && typeof error === "object" && "code" in error
            ? String(error.code)
            : "EXECUTION_ERROR";
        failExplicitKnowledgeToolEvent(
          event,
          user,
          query,
          reference,
          error instanceof Error ? error.message : "Knowledge 查询失败",
          code,
          Date.now() - startedAt
        );
        tool.metadata = JSON.parse(JSON.stringify(tool.metadata));
        await owner.replaceOutput(owner.session, [tool.id]);
        throw error;
      } finally {
        if (owner.speedTask)
          owner.recordSpeedTool({
            id,
            name: reference.mode === "research" ? "知识库研究" : "知识库检索",
            offsetMs: speedStart - owner.speedTask.origin,
            durationMs: performance.now() - speedStart,
            status,
          });
      }
    }
  } finally {
    await scope.dispose();
  }
}
