// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, ref } from "vue";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useLlmChatUiState } from "../ui/useLlmChatUiState";
import { useChatParameterActions } from "../ui/useChatParameterActions";
import { useChatInputManager } from "./useChatInputManager";
import {
  initLocalParams,
  parameterEdit,
} from "@/tools/agent-manager/utils/parameterEdits";
import {
  resolveEffectiveThinking,
  THINKING_PARAMETER_KEYS,
  thinkingOutputLimit,
} from "@/shared/chat/parameter-config";
import type { ThinkingOverride, LlmParameters } from "@/shared/chat/llm";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const errors = createModuleErrorHandler("llm-chat/thinking-control");
export function useThinkingControl() {
  const input = useChatInputManager();
  const agents = useAgentStore();
  const chat = useLlmChatStore();
  const profiles = useLlmProfiles();
  const actions = useChatParameterActions();
  const { currentAgentId } = useLlmChatUiState();
  const busy = ref(false);
  const temporary = computed(() => !!input.temporaryModel.value);
  const agent = computed(() =>
    currentAgentId.value ? agents.getAgentById(currentAgentId.value) : undefined
  );
  const sessionId = computed(
    () => input.activeSessionId.value ?? chat.currentSessionId
  );
  const profile = computed(() => {
    const binding = input.temporaryModel.value ?? agent.value;
    return binding?.profileId
      ? profiles.getProfileById(binding.profileId)
      : undefined;
  });
  const model = computed(() => {
    const binding = input.temporaryModel.value ?? agent.value;
    return profile.value?.models.find((model) => model.id === binding?.modelId);
  });
  const type = computed(() =>
    model.value?.capabilities?.thinking
      ? (model.value.capabilities.thinkingConfigType ?? "none")
      : "none"
  );
  const resolveInput = computed(() => ({
    agentParameters: agent.value?.parameters,
    sessionOverrides: sessionId.value
      ? chat.getSessionDetailById(sessionId.value)?.parameterOverrides
      : undefined,
    thinkingOverride: temporary.value
      ? input.temporaryThinking.value
      : undefined,
    model: model.value,
    profile: profile.value,
  }));
  const resolved = computed(() => resolveEffectiveThinking(resolveInput.value));
  const maxBudget = computed(() =>
    Math.max(1, thinkingOutputLimit(model.value) - 1024)
  );
  const isDefault = computed(() =>
    ["model-default", "provider-default"].includes(resolved.value.source)
  );
  const effortLabels: Record<string, string> = {
    none: "无",
    minimal: "极低",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "极高",
    max: "最高",
  };
  const valueLabel = computed(() => {
    const value = resolved.value.effective;
    if (value.thinkingEnabled === false) return "关";
    if (type.value === "effort")
      return (
        effortLabels[value.reasoningEffort ?? ""] ??
        value.reasoningEffort ??
        "默认"
      );
    if (type.value === "budget" && value.thinkingBudget)
      return `${Math.round(value.thinkingBudget / 1024)}k`;
    return value.thinkingEnabled === true ? "开" : "默认";
  });
  const customParametersHint =
    "自定义参数生效中，请在智能体的「模型与生成」或渠道模型设置中调整";
  const description = computed(() => {
    if (resolved.value.source === "custom") return customParametersHint;
    const state = isDefault.value
      ? `默认（${resolved.value.source === "model-default" ? `模型预设：${valueLabel.value}` : "服务端决定"}）`
      : valueLabel.value;
    return `${model.value?.name ?? ""} · 思考：${state}；${temporary.value ? "用于临时模型" : "修改后保存到当前智能体"}${type.value === "switch" ? "；右键恢复默认" : ""}`;
  });
  async function setThinking(value: ThinkingOverride) {
    if (busy.value) return;
    if (resolved.value.source === "custom") {
      customMessage.info(customParametersHint);
      return;
    }
    busy.value = true;
    try {
      let patch = { ...value };
      if (type.value === "budget" && patch.thinkingEnabled)
        patch = {
          ...patch,
          ...resolveEffectiveThinking({
            ...resolveInput.value,
            thinkingOverride: patch,
          }).effective,
        };
      if (temporary.value) {
        input.setTemporaryThinking(patch);
        return;
      }
      if (!agent.value) return;
      const before = initLocalParams(agent.value.parameters ?? {});
      const next: LlmParameters = { ...before };
      const enabled = new Set(before.enabledParameters);
      for (const key of THINKING_PARAMETER_KEYS) {
        delete next[key];
        enabled.delete(key);
      }
      for (const [key, v] of Object.entries(patch)) {
        if (v === null || v === "") continue;
        Object.assign(next, { [key]: v });
        enabled.add(
          key as NonNullable<LlmParameters["enabledParameters"]>[number]
        );
      }
      next.enabledParameters = [...enabled];
      await actions.editParameters(
        agent.value.id,
        parameterEdit(before, next),
        { sessionId: sessionId.value ?? undefined, clearSessionThinking: true }
      );
    } catch (error) {
      errors.handle(error, {
        userMessage: "保存思考设置失败，请重试",
        showToUser: true,
      });
    } finally {
      busy.value = false;
    }
  }
  const reset = () =>
    setThinking(
      type.value === "effort"
        ? { reasoningEffort: "" }
        : { thinkingEnabled: null }
    );
  return {
    temporary,
    model,
    type,
    busy,
    resolved,
    maxBudget,
    isDefault,
    valueLabel,
    description,
    setThinking,
    reset,
    effortLabels,
  };
}
