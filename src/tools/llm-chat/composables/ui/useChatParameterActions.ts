// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import type { ChatAgent, AgentEditData } from "@/shared/agents/types";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { LlmModelInfo } from "@/types/llm-profiles";

import {
  applyParameterEdit,
  type ParameterEdit,
} from "@/tools/agent-manager/utils/parameterEdits";
import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";
import { THINKING_PARAMETER_KEYS } from "@/shared/chat/parameter-config";
type AgentUpdates = Partial<Omit<ChatAgent, "parameters">>;
export type ChatParameterAction =
  | { kind: "appearance"; agentId: string; profileId: string }
  | { kind: "update-agent"; agentId: string; updates: AgentUpdates }
  | {
      kind: "edit-parameters";
      agentId: string;
      edit: ParameterEdit;
      sessionId?: string;
      clearSessionThinking?: boolean;
    }
  | { kind: "save-agent"; agentId: string; data: AgentEditData }
  | {
      kind: "preset";
      agentId: string;
      next: ChatMessageNode;
      previous: ChatMessageNode;
    }
  | { kind: "refresh"; agentId: string }
  | {
      kind: "model";
      profileId: string;
      modelId: string;
      model: LlmModelInfo;
      expectedRevision: string | null;
    };

const agentWrites = new Map<string, Promise<unknown>>();
/** Partial parameter edits merge against the latest accepted Agent, in UI action order. */
export async function executeChatParameterAction(action: ChatParameterAction) {
  const agents = useAgentStore();
  if (action.kind === "model") {
    const profiles = useLlmProfiles();
    const profile = profiles.getProfileById(action.profileId);
    if (!profile) throw new Error("找不到对应的服务配置，请重新选择模型");
    const index = profile.models.findIndex(
      (model) => model.id === action.modelId
    );
    if (index < 0) throw new Error("模型已删除，请保留草稿并重新加载");
    const models = [...profile.models];
    models[index] = action.model;
    await profiles.saveProfile(
      { ...profile, models },
      { expectedRevision: action.expectedRevision }
    );
    return;
  }
  const previous = agentWrites.get(action.agentId) ?? Promise.resolve();
  const operation = previous
    .catch(() => {})
    .then(async () => {
      switch (action.kind) {
        case "edit-parameters":
        case "update-agent": {
          await agents.saveAgentDraft(action.agentId, (current) =>
            action.kind === "edit-parameters"
              ? {
                  parameters: applyParameterEdit(
                    current.parameters ?? {
                      maxTokens: DEFAULT_MAX_OUTPUT_TOKENS,
                    },
                    action.edit
                  ),
                }
              : action.updates
          );
          if (
            action.kind === "edit-parameters" &&
            action.clearSessionThinking &&
            action.sessionId
          ) {
            const { useLlmChatStore } =
              await import("../../stores/llmChatStore");
            const sessions = useLlmChatStore();
            const detail = await sessions.ensureSessionDetailLoaded(
              action.sessionId
            );
            if (detail?.parameterOverrides) {
              const overrides = { ...detail.parameterOverrides };
              const keys = new Set<string>([
                ...THINKING_PARAMETER_KEYS,
                ...action.edit.fields.map((field) => field.key),
              ]);
              for (const key of keys)
                delete (overrides as Record<string, unknown>)[key];
              if (overrides.enabledParameters) {
                const enabled = new Set(
                  overrides.enabledParameters.filter((key) => !keys.has(key))
                );
                const agentParams = agents.getAgentById(
                  action.agentId
                )?.parameters;
                for (const key of agentParams?.enabledParameters ?? [])
                  if (keys.has(key)) enabled.add(key);
                overrides.enabledParameters = [...enabled];
              }
              await sessions.updateSession(action.sessionId, {
                parameterOverrides: overrides,
              });
            }
          }
          return;
        }
        case "appearance":
          return agents.saveAgentDraft(action.agentId, (current) => {
            const book = current.chatAppearance;
            if (
              !book ||
              book.disabled ||
              !book.profiles.some((p) => p.id === action.profileId)
            )
              throw new Error("该外观已移除或停用，请重新选择");
            return { chatAppearance: { ...book, activeId: action.profileId } };
          });
        case "save-agent":
          return agents.saveAgentFromEditor(action.data, action.agentId);
        case "preset":
          return agents.savePresetMessage(
            action.agentId,
            action.next,
            action.previous
          );
        case "refresh":
          return agents.refreshAgentFromFile(action.agentId);
      }
    });
  agentWrites.set(action.agentId, operation);
  try {
    return await operation;
  } finally {
    if (agentWrites.get(action.agentId) === operation)
      agentWrites.delete(action.agentId);
  }
}

export function useChatParameterActions() {
  const bus = useWindowSyncBus();
  async function request<T = void>(action: ChatParameterAction): Promise<T> {
    action = JSON.parse(JSON.stringify(action)) as ChatParameterAction;
    if (bus.windowType !== "detached-component")
      return (await executeChatParameterAction(action)) as T;
    const receipt = await bus.requestAction<
      ChatParameterAction,
      {
        result: T;
        agent?: ChatAgent | null;
        sessionParameters?: import("@/shared/chat/llm").LlmParameters;
      }
    >("llm-chat:parameters", action);
    if ("agentId" in action && receipt.agent !== undefined) {
      const store = useAgentStore();
      const index = store.agents.findIndex(
        (agent) => agent.id === action.agentId
      );
      if (receipt.agent === null) {
        if (index >= 0) store.agents.splice(index, 1);
      } else if (index < 0) store.agents.push(receipt.agent);
      else if (
        (store.agents[index].repositoryRevision ?? 0) <=
        (receipt.agent.repositoryRevision ?? 0)
      )
        store.agents.splice(index, 1, receipt.agent);
    }
    if (action.kind === "model") await useLlmProfiles().loadProfiles(true);
    if (
      action.kind === "edit-parameters" &&
      action.sessionId &&
      receipt.sessionParameters !== undefined
    ) {
      const { useLlmChatStore } = await import("../../stores/llmChatStore");
      const detail = useLlmChatStore().getSessionDetailById(action.sessionId);
      if (detail) detail.parameterOverrides = receipt.sessionParameters;
    }
    return receipt.result;
  }
  return {
    selectAppearance: (agentId: string, profileId: string) =>
      request({ kind: "appearance", agentId, profileId }),
    editParameters: (
      agentId: string,
      edit: ParameterEdit,
      options?: { sessionId?: string; clearSessionThinking?: boolean }
    ) => request({ kind: "edit-parameters", agentId, edit, ...options }),
    updateAgent: (agentId: string, updates: AgentUpdates) =>
      request({ kind: "update-agent", agentId, updates }),
    saveAgent: (agentId: string, data: AgentEditData) =>
      request({ kind: "save-agent", agentId, data }),
    savePreset: (
      agentId: string,
      next: ChatMessageNode,
      previous: ChatMessageNode
    ) => request({ kind: "preset", agentId, next, previous }),
    refreshAgent: (agentId: string) =>
      request<
        Awaited<
          ReturnType<ReturnType<typeof useAgentStore>["refreshAgentFromFile"]>
        >
      >({ kind: "refresh", agentId }),
    saveModel: (
      profileId: string,
      modelId: string,
      model: LlmModelInfo,
      expectedRevision: string | null
    ) =>
      request({ kind: "model", profileId, modelId, model, expectedRevision }),
  };
}
