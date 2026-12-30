// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { h, ref, type Ref } from "vue";
import { ElMessageBox } from "element-plus";
import { customMessage } from "@/utils/customMessage";
import { nativeHistoryRequests, resolveNativeHistoryCall } from "@/shared/chat/native-tool-history";
import NativeToolReparseSelection from "../../components/message/NativeToolReparseSelection.vue";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../../shared/chat/session";
import type { Asset } from "@/types/asset-management";
import type { VirtualTextAttachment } from "../../../../shared/chat/types/virtual-attachment";
import type { KnowledgeReference } from "@/shared/knowledge/types";
import { activeSessionMentions, type SessionMentions } from "@/shared/chat/session-mentions";
import type { ModelIdentifier } from "../../../../shared/chat/llm";
import type { ChatGenerationCommand } from "@/shared/runtime/chat-generation";
import type { createSessionAccessManager } from "./sessionAccessManager";
import type { createBackendGenerationManager } from "./backendGenerationManager";
import { backendChatGenerationClient } from "@/services/backend-chat-generation-client";
import { useChatStorageSeparated } from "../../composables/storage/useChatStorageSeparated";
import { createGenerationSubmissionStorage } from "../../composables/storage/generationSubmissionStorage";
import { sessionViews } from "../../composables/storage/sessionViews";
import { BranchNavigator } from "../../utils/BranchNavigator";
import { useChatInputManager } from "../../composables/input/useChatInputManager";
import { resolveSessionMentions } from "../../composables/input/resolveSessionMentions";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { deepEqual } from "@/utils/sync-helpers";
import { captureComposer } from "../../services/composerFeedback";
import { stableJson } from "@/shared/runtime/json";
import type { JsonValue } from "@/shared/runtime/tools";
import { GenerationSubmissionQueue } from "../../services/generationSubmissionQueue";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  completeChatInput,
  cancelChatInputCompletion,
} from "../../services/inputCompletion";
export interface SendMessageOptions {
  /** Detached composers acknowledge acceptance while the owner watches the reply. */
  returnOnAcceptance?: boolean;
  attachments?: Asset[];
  virtualAttachments?: VirtualTextAttachment[];
  temporaryModel?: ModelIdentifier | null;
  thinkingOverride?: import("@/shared/chat/llm").ThinkingOverride;
  knowledgeReference?: KnowledgeReference | null;
  sessionMentions?: SessionMentions;
  parentId?: string;
  composer?: ChatGenerationCommand["composer"];
  disableMacroParsing?: boolean;
  agentId?: string;
  sessionId?: string;
  /** 子智能体派发深度，子会话沿用父级深度加一。 */
  delegationDepth?: number;
}
export interface GenerationOptions {
  thinkingOverride?: import("@/shared/chat/llm").ThinkingOverride;
  modelId?: string;
  profileId?: string;
  agentId?: string;
  sessionId?: string;
}
interface GenerationState {
  sessionIndexMap: Ref<Map<string, ChatSessionIndex>>;
  sessionDetailMap: Ref<Map<string, ChatSessionDetail>>;
  currentSessionId: Ref<string | null>;
}
interface Managers {
  access: ReturnType<typeof createSessionAccessManager>;
  observer: Pick<
    ReturnType<typeof createBackendGenerationManager>,
    "attach" | "watch" | "followFrom" | "syncSession"
  >;
  executeOrProxy: <T>(
    action: string,
    params: unknown,
    localFn: () => T | Promise<T>
  ) => Promise<T>;
  // Injectable command/projection ports keep tests at the public action boundary.
  client?: Pick<
    typeof backendChatGenerationClient,
    "submit" | "list" | "start" | "cancel" | "read"
  >;
  storage?: ReturnType<typeof useChatStorageSeparated>;
  submissions?: ReturnType<typeof createGenerationSubmissionStorage>;
  getAgentId?: () => string | null;
}
export function createSessionGenerationManager(
  state: GenerationState,
  managers: Managers
) {
  const completions = new Map<string, string>();
  const completionErrors = createModuleErrorHandler(
    "llm-chat/input-completion"
  );
  const client = managers.client ?? backendChatGenerationClient;
  const storage = managers.storage ?? useChatStorageSeparated();
  const getAgentId =
    managers.getAgentId ?? (() => useLlmChatUiState().currentAgentId.value);
  const input = () => useChatInputManager();
  const outbox = new GenerationSubmissionQueue({
    ...(managers.submissions ??
      createGenerationSubmissionStorage(useWindowSyncBus().windowLabel)),
    submit: (command) => client.submit(command),
    async accepted(entry, receipt) {
      // 收到回执即可清理本次输入，避免会话同步较慢时已发送的内容滞留。
      const drafts = entry.draft ? input() : undefined;
      if (drafts && entry.draft) {
        await drafts.ready;
        drafts.clearSubmittedDraft(receipt.sessionId, entry.draft);
      }
      // Ownership is discovered before the accepted tree is exposed to the rest of the window.
      await managers.observer.attach(receipt.sessionId);
      const detail = state.sessionDetailMap.value.get(receipt.sessionId);
      const index = state.sessionIndexMap.value.get(receipt.sessionId);
      if (detail && index) {
        const applied = await managers.observer.syncSession(
          index,
          detail,
          receipt.acceptedSessionRevision
        );
        const followNodeId = detail.nodes[receipt.assistantNodeId]
          ? receipt.assistantNodeId
          : receipt.userNodeId && detail.nodes[receipt.userNodeId]
            ? receipt.userNodeId
            : undefined;
        if (
          applied !== null &&
          followNodeId &&
          detail.nodes[followNodeId] &&
          detail.activeLeafId === entry.readingLeaf
        ) {
          detail.activeLeafId = followNodeId;
          BranchNavigator.updateSelectionMemory(detail, followNodeId);
          sessionViews.remember(detail);
        } else if (
          applied &&
          !followNodeId &&
          detail.activeLeafId === entry.readingLeaf &&
          ["send", "reply", "continue"].includes(entry.command.mode)
        ) {
          managers.observer.followFrom(receipt.id, entry.readingLeaf);
        }
      }
      await drafts?.flushDrafts();
      void managers.observer.watch(receipt.id).catch(() => {});
    },
  });
  const intentKey = (value: unknown) =>
    stableJson(JSON.parse(JSON.stringify(value)) as JsonValue);
  async function submit(
    sessionId: string,
    intent: unknown,
    prepare: () => Promise<
      Omit<ChatGenerationCommand, "operationId" | "expectedSessionRevision">
    >,
    capturedMentions?: SessionMentions,
    originalLeaf?: string,
    returnOnAcceptance = false
  ) {
    const receipt = await outbox.submit(
      sessionId,
      intentKey(intent),
      async () => {
        const { index, detail } =
          managers.access.resolveSessionContext(sessionId);
        const readingLeaf = originalLeaf ?? detail.activeLeafId;
        const drafts = input();
        await drafts.ready;
        const draft = drafts.getDraftSnapshot(sessionId);
        const command = JSON.parse(JSON.stringify(await prepare())) as Awaited<
          ReturnType<typeof prepare>
        >;
        await storage.persistSession(index, detail);
        if (!index.repositoryRevision) throw new Error("请先保存当前会话");
        const matches =
          capturedMentions !== undefined &&
          draft.text.trim() === command.input!.text.trim() &&
          deepEqual(
            draft.attachments.map((asset) => asset.id),
            command.input!.attachmentIds ?? []
          ) &&
          deepEqual(
            draft.virtualAttachments ?? [],
            command.input!.virtualAttachments ?? []
          ) &&
          deepEqual(
            draft.knowledgeReference ?? null,
            command.input!.knowledgeReference ?? null
          ) &&
          deepEqual(draft.sessionMentions ?? {}, capturedMentions);
        return {
          intent: intentKey(intent),
          readingLeaf,
          command: {
            ...command,
            operationId: crypto.randomUUID(),
            expectedSessionRevision: index.repositoryRevision,
          },
          ...(matches ? { draft } : {}),
        };
      }
    );
    if (returnOnAcceptance) return;
    const run = (await client.read(receipt.id)).snapshot;
    if (!run.awaitingStart && !run.pendingBranch)
      await managers.observer.watch(receipt.id);
  }
  function agent(id?: string) {
    const effective = id || getAgentId();
    if (!effective) throw new Error("请先选择一个智能体");
    return { id: effective };
  }
  async function startQueued(sessionId: string, nodeId: string) {
    const run = (await client.list(sessionId, true)).find(
      (run) =>
        run.status === "queued" &&
        (run.nodeIds.includes(nodeId) || run.inputNodeIds?.includes(nodeId))
    );
    if (!run) return false;
    await client.start(run.id);
    await managers.observer.attach(sessionId);
    await managers.observer.watch(run.id);
    return true;
  }
  async function sendMessage(
    content: string,
    options?: SendMessageOptions
  ): Promise<void> {
    options = options ? JSON.parse(JSON.stringify(options)) : undefined;
    return managers.executeOrProxy(
      "send-message",
      { content, options },
      async () => {
        const { sessionId, detail } = managers.access.resolveSessionContext(
          options?.sessionId
        );
        const targetNodeId =
          options?.parentId || detail.activeLeafId || detail.rootNodeId;
        const readingLeaf = options?.composer
          ? targetNodeId
          : detail.activeLeafId;
        const composer =
          options?.composer ?? captureComposer(detail, targetNodeId);
        const selectedAgent = agent(options?.agentId);
        const mentions = activeSessionMentions(content, options?.sessionMentions);
        const sendInput = {
          text: content,
          attachmentIds: options?.attachments?.map((asset) => asset.id),
          virtualAttachments: options?.virtualAttachments,
          enableMacroParsing: !options?.disableMacroParsing,
          knowledgeReference: options?.knowledgeReference ?? undefined,
        };
        try {
          await submit(
            sessionId,
            { mode: "send", input: sendInput, agent: selectedAgent, options },
            async () => {
              const sessionMentions = Object.keys(mentions).length
                ? await resolveSessionMentions(mentions)
                : undefined;
              return {
                sessionId,
                mode: "send",
                targetNodeId,
                branchQueue: true,
                composer: await composer,
                agent: selectedAgent,
                input: { ...sendInput, sessionMentions },
                modelOverride: options?.temporaryModel ?? undefined,
                thinkingOverride: options?.thinkingOverride,
                delegationDepth: options?.delegationDepth,
              };
            },
            mentions,
            readingLeaf,
            options?.returnOnAcceptance
          );
        } catch (error) {
          const code = (error as { code?: string })?.code;
          if (
            code === "SESSION_BRANCH_CHANGED" ||
            code === "SESSION_NODE_NOT_FOUND" ||
            code === "SESSION_REVISION_CONFLICT"
          ) {
            const index = state.sessionIndexMap.value.get(sessionId);
            if (index && state.sessionDetailMap.value.get(sessionId) === detail)
              await managers.observer.syncSession(index, detail);
          }
          throw error;
        }
      }
    );
  }
  async function generate(
    nodeId: string,
    mode: "reply" | "continue" | "reparse",
    options?: GenerationOptions
  ) {
    const sessionId = managers.access.resolveSessionIdForNode(
      nodeId,
      options?.sessionId
    );
    if (!sessionId) return;

    const { detail } = managers.access.resolveSessionContext(sessionId);
    const node = detail.nodes[nodeId];
    if (!node) throw new Error("消息已删除，请重新选择");
    const readNativeSelection = (current: ChatSessionDetail) => {
      const target = current.nodes[nodeId];
      if (!target) return [];
      return nativeHistoryRequests(target).map((request) => ({
        id: request.requestId,
        label: request.toolName,
        ...resolveNativeHistoryCall(request, target, current.nodes),
        toolId: request.toolId,
        methodName: request.methodName,
      }));
    };
    const selection = mode === "reparse" && node.metadata?.toolCallFormat === "native"
      ? readNativeSelection(detail) : undefined;
    let nativeReparseRequestIds: string[] | undefined;
    if (selection) {
      if (!selection.length) throw new Error("此消息没有可重新执行的原生调用");
      const selected = ref<string[]>([]);
      try {
        await ElMessageBox({
          title: "重新解析工具",
          lockScroll: false,
          showCancelButton: true,
          confirmButtonText: "执行所选调用",
          cancelButtonText: "取消",
          message: () => h(NativeToolReparseSelection, {
            calls: selection.map((call) => ({
              id: call.id,
              name: call.label,
              arguments: call.arguments,
            })),
            modelValue: selected.value,
            "onUpdate:modelValue": (ids) => { selected.value = ids; },
          }),
          beforeClose(action, _instance, close) {
            if (action === "confirm" && !selected.value.length)
              customMessage.warning("请选择至少一条工具调用");
            else close();
          },
        });
      } catch (error) {
        if (error === "cancel" || error === "close") return false;
        throw error;
      }
      nativeReparseRequestIds = selected.value;
    }
    const selectedAgent = agent(
      options?.agentId ||
        (mode === "reparse"
          ? node.metadata?.agentId
          : mode === "continue"
            ? getAgentId() || node.metadata?.agentId
            : undefined)
    );
    const retryToolReply =
      mode === "reply" &&
      !!(
        node.metadata?.toolReplyRecovery?.source ??
        node.metadata?.toolReplySource
      );
    const targetNodeId =
      mode === "reply" && node.role === "assistant" && !retryToolReply
        ? node.parentId
        : nodeId;
    if (!targetNodeId) throw new Error("消息缺少上下文，请重新选择");
    if (mode !== "reparse" && (await startQueued(sessionId, nodeId))) return;
    await submit(
      sessionId,
      { mode, nodeId, options, agent: selectedAgent, nativeReparseRequestIds },
      async () => {
        if (selection && !deepEqual(selection, readNativeSelection(managers.access.resolveSessionContext(sessionId).detail)))
          throw new Error("工具调用已变化，请重新选择");
        return {
        sessionId,
        targetNodeId,
        ...(nativeReparseRequestIds ? { nativeReparseRequestIds } : {}),
        ...(retryToolReply ? { retryToolReply: true } : {}),
        mode: mode === "continue" && node.role === "user" ? "reply" : mode,
        agent: selectedAgent,
        thinkingOverride: options?.thinkingOverride,
        ...(options?.profileId && options.modelId
          ? {
              modelOverride: {
                profileId: options.profileId,
                modelId: options.modelId,
              },
            }
          : {}),
        };
      }
    );
    return true;
  }
  const continueGeneration = (nodeId: string, options?: GenerationOptions) =>
    managers.executeOrProxy("continue-generation", { nodeId, options }, () =>
      generate(nodeId, "continue", options)
    );
  const regenerateFromNode = (nodeId: string, options?: GenerationOptions) =>
    managers.executeOrProxy("regenerate-from-node", { nodeId, options }, () =>
      generate(nodeId, "reply", options)
    );
  const reparseNodeTools = (nodeId: string, options?: GenerationOptions) =>
    managers.executeOrProxy("reparse-tools", { nodeId, options }, () =>
      generate(nodeId, "reparse", options)
    );
  return {
    sendMessage,
    continueGeneration,
    regenerateFromNode,
    reparseNodeTools,
    recoverSubmissions: () => outbox.recover(),
    hasSessionWork: (id: string) =>
      completions.has(id) || outbox.hasSessionWork(id),
    async regenerateLastMessage() {
      const { detail } = managers.access.resolveSessionContext();
      if (detail.nodes[detail.activeLeafId]?.role === "assistant")
        await regenerateFromNode(detail.activeLeafId, { sessionId: detail.id });
    },
    async completeInput(
      content: string,
      options?: { modelId?: string; profileId?: string; sessionId?: string }
    ) {
      const sessionId = options?.sessionId || state.currentSessionId.value;
      if (!sessionId) return;
      const drafts = input();
      await drafts.ready;
      if (drafts.getDraftSnapshot(sessionId).text !== content) return;
      const previous = completions.get(sessionId);
      const requestId = crypto.randomUUID();
      completions.set(sessionId, requestId);
      if (previous) void cancelChatInputCompletion(previous).catch(() => {});
      try {
        const completion = await completeChatInput(
          content,
          { ...options, sessionId },
          requestId
        );
        if (
          completions.get(sessionId) === requestId &&
          drafts.getDraftSnapshot(sessionId).text === content &&
          completion
        )
          drafts.addContent(completion, "append", sessionId);
      } catch (error) {
        if (
          completions.get(sessionId) === requestId &&
          (error as { code?: string })?.code !== "INPUT_COMPLETION_CANCELED"
        )
          completionErrors.handle(error, {
            userMessage: "输入补全失败，请检查模型设置后重试",
            showToUser: true,
          });
      } finally {
        if (completions.get(sessionId) === requestId)
          completions.delete(sessionId);
      }
    },
  };
}
