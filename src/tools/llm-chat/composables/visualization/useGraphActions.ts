// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "../../../../shared/chat/content";
import type { Ref } from "vue";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../../shared/chat/session";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import type { Asset } from "@/types/asset-management";
import type { SessionTreeMutation } from "@/shared/chat/tree";
import type { NativeArgumentEdit } from "@/shared/chat/native-tool-history";
import { useLlmChatUiState } from "../ui/useLlmChatUiState";
import { useUserProfileStore } from "../../stores/userProfileStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useBranchManager } from "../session/useBranchManager";
import { executeSessionTreeCommand } from "../session/sessionTreeCommands";
import { sessionViews } from "../storage/sessionViews";

/** UI intents and reading selection. Accepted tree/history changes come from Bun. */
export function useGraphActions(
  currentSession: Ref<ChatSessionDetail | null>,
  sessionIndexMap?: Ref<Map<string, ChatSessionIndex>>,
  sessionDetailMap?: Ref<Map<string, ChatSessionDetail>>,
  submit = executeSessionTreeCommand
) {
  const { currentAgentId } = useLlmChatUiState();
  const branchManager = useBranchManager();
  function resolveSession(
    nodeId: string,
    explicitSessionId?: string | null
  ): ChatSessionDetail | null {
    if (explicitSessionId)
      return sessionDetailMap?.value.get(explicitSessionId) || null;
    const current = currentSession.value;
    if (current?.nodes[nodeId] || nodeId.startsWith("preset-")) return current;
    for (const detail of sessionDetailMap?.value.values() ?? [])
      if (detail.nodes[nodeId]) return detail;
    return null;
  }
  async function execute(
    nodeId: string,
    mutation: SessionTreeMutation,
    sessionId?: string | null,
    operation?: object
  ): Promise<void> {
    const detail = resolveSession(nodeId, sessionId);
    const index = detail && sessionIndexMap?.value.get(detail.id);
    if (!detail || !index) throw new Error("会话已被删除，请重新打开会话");
    await submit(index, detail, mutation, operation);
  }
  async function editMessage(
    nodeId: string,
    content: string | ChatMessageNode["content"],
    attachments?: Asset[],
    sessionId?: string | null,
    virtualAttachments?: ChatMessageNode["virtualAttachments"],
    nativeArgumentEdits?: NativeArgumentEdit[],
    operation?: object,
    sessionMentions?: import("@/shared/chat/session-mentions").SessionMentions
  ): Promise<void> {
    if (nodeId.startsWith("preset-")) {
      if (
        currentAgentId.value &&
        !useAgentStore().updatePresetMessage(
          currentAgentId.value,
          nodeId,
          typeof content === "string" ? content : getMessageText({ content })
        )
      )
        throw new Error("请通过组合消息的结构编辑器修改正文");
      return;
    }
    await execute(
      nodeId,
      {
        kind: "edit",
        nodeId,
        content,
        ...(attachments === undefined ? {} : { attachments }),
        ...(virtualAttachments === undefined ? {} : { virtualAttachments }),
        ...(nativeArgumentEdits === undefined ? {} : { nativeArgumentEdits }),
        ...(sessionMentions && { sessionMentions }),
      },
      sessionId,
      operation
    );
  }
  function switchBranch(nodeId: string, sessionId?: string | null): void {
    const session = resolveSession(nodeId, sessionId);
    if (session && branchManager.switchBranch(session, nodeId))
      sessionViews.remember(session);
  }
  function switchToSiblingBranch(
    nodeId: string,
    direction: "prev" | "next",
    sessionId?: string | null
  ): void {
    const session = resolveSession(nodeId, sessionId);
    if (!session) return;
    branchManager.switchToSiblingBranch(session, nodeId, direction);
    sessionViews.remember(session);
  }
  // Fire-and-forget controls have one reporting owner; editors return rejections
  // so their caller retains the unsaved form instead of closing it.
  const control = (
    nodeId: string,
    mutation: SessionTreeMutation,
    sessionId?: string | null
  ) => execute(nodeId, mutation, sessionId).catch(() => {});
  return {
    editMessage,
    updateNodeData: (
      nodeId: string,
      updates: Partial<ChatMessageNode>,
      sessionId?: string | null,
      operation?: object
    ) =>
      execute(nodeId, { kind: "update", nodeId, updates }, sessionId, operation),
    deleteMessage: (nodeId: string, sessionId?: string | null) =>
      control(nodeId, { kind: "delete", nodeId }, sessionId),
    switchBranch,
    switchToSiblingBranch,
    createBranch: (nodeId: string, sessionId?: string | null) => {
      const source = resolveSession(nodeId, sessionId)?.nodes[nodeId];
      let userIdentity: Extract<
        SessionTreeMutation,
        { kind: "branch" }
      >["userIdentity"];
      if (
        source?.role === "user" &&
        !source.metadata?.userProfileId &&
        !source.metadata?.isGreeting
      ) {
        const agent = currentAgentId.value
          ? useAgentStore().getAgentById(currentAgentId.value)
          : null;
        const profile = useUserProfileStore().getEffectiveProfile(
          agent?.userProfileId
        );
        if (profile)
          userIdentity = {
            userProfileId: profile.id,
            userProfileName: profile.displayName || profile.name,
            ...(profile.icon === undefined
              ? {}
              : { userProfileIcon: profile.icon }),
          };
      }
      return control(
        nodeId,
        { kind: "branch", nodeId, ...(userIdentity ? { userIdentity } : {}) },
        sessionId
      );
    },
    createBranchFromEdit: (
      nodeId: string,
      content: string | ChatMessageNode["content"],
      attachments?: Asset[],
      sessionId?: string | null,
      nodeData?: Partial<ChatMessageNode>,
      nativeArgumentEdits?: NativeArgumentEdit[],
      operation?: object,
      sessionMentions?: import("@/shared/chat/session-mentions").SessionMentions
    ) =>
      execute(
        nodeId,
        {
          kind: "branchFromEdit",
          nodeId,
          content,
          ...(attachments === undefined ? {} : { attachments }),
          ...(nodeData === undefined ? {} : { nodeData }),
          ...(nativeArgumentEdits === undefined ? {} : { nativeArgumentEdits }),
          ...(sessionMentions && { sessionMentions }),
        },
        sessionId,
        operation
      ),
    toggleNodeEnabled: (nodeId: string, sessionId?: string | null) => {
      if (nodeId.startsWith("preset-")) {
        if (currentAgentId.value)
          useAgentStore().togglePresetMessageEnabled(
            currentAgentId.value,
            nodeId
          );
        return Promise.resolve();
      }
      return control(nodeId, { kind: "toggle", nodeId }, sessionId);
    },
    graftBranch: (
      nodeId: string,
      parentId: string,
      sessionId?: string | null
    ) => control(nodeId, { kind: "graft", nodeId, parentId }, sessionId),
    moveNode: (nodeId: string, parentId: string, sessionId?: string | null) =>
      control(nodeId, { kind: "move", nodeId, parentId }, sessionId),
    updateMessageTranslation: (
      nodeId: string,
      translation: unknown,
      sessionId?: string | null
    ) =>
      control(nodeId, { kind: "translation", nodeId, translation }, sessionId),
  };
}
