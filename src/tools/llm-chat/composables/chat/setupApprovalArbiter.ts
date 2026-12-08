// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * 审批仲裁器装配（方案 C：审批入口依赖注入）
 *
 * llmChatStore 初始化时调用一次；全局渠道设置异步加载（fire-and-forget），
 * 仲裁时实时读取。Agent 级配置从 agentStore 的 toolCallConfig.decisionArbitration
 * 解析并合并默认值。
 */

import { watch } from "vue";
import {
  createDecisionArbiterState,
  setArbitrationConcurrency,
} from "@/services/decision-arbiter/core";
import { recentUserIntent } from "../../../../shared/chat/user-intent";
import { buildApprovalConversation } from "../../../../shared/chat/approval-context";
import { setApprovalArbiter } from "@/tools/llm-chat/stores/toolCallingStore";
import {
  createDecisionArbiter,
  getDecisionChannelSettings,
  loadDecisionChannelSettings,
} from "@/services/decision-arbiter";
import {
  DEFAULT_DECISION_ARBITRATION_CONFIG,
  type DecisionArbitrationConfig,
} from "@/services/decision-arbiter/types";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useLlmRequest } from "@/composables/useLlmRequest";
import { useLlmChatStore } from "@/tools/llm-chat/stores/llmChatStore";
import { createModuleLogger } from "@/utils/logger";

const logger = createModuleLogger("llm-chat/arbiter-assembly");

let assembled = false;

/** 解析 Agent 级仲裁配置（未启用 Agent 或未配置时返回默认值）。 */
export function resolveArbitrationConfig(
  agentId?: string
): DecisionArbitrationConfig {
  if (!agentId) return { ...DEFAULT_DECISION_ARBITRATION_CONFIG };
  try {
    const agentStore = useAgentStore();
    const agent = agentStore.getAgentById(agentId);
    const cfg = agent?.toolCallConfig?.decisionArbitration;
    if (!cfg) return { ...DEFAULT_DECISION_ARBITRATION_CONFIG };
    return { ...DEFAULT_DECISION_ARBITRATION_CONFIG, ...cfg };
  } catch {
    return { ...DEFAULT_DECISION_ARBITRATION_CONFIG };
  }
}

/**
 * 读取指定会话活动路径上最近一条用户消息摘要（帮助 intent 评估）。
 * 必须按请求所属会话读取：外部 / VCP 请求未携带本地聊天会话时不返回任何内容，
 * 避免把当前 UI 会话的无关用户消息附加到外部请求的裁决上下文。
 */
export function getRecentUserMessage(
  sessionId?: string,
  maxChars = 400
): string | undefined {
  if (!sessionId) return undefined;
  try {
    const llmChatStore = useLlmChatStore();
    const path = llmChatStore.getActivePathBySessionId(sessionId);
    return recentUserIntent(path)?.slice(0, maxChars);
  } catch {
    return undefined;
  }
}

/**
 * 装配审批仲裁器。幂等；重复调用只刷新渠道设置。
 */
export function setupApprovalArbiter(): void {
  // 渠道设置异步加载，加载完成后仲裁时实时读取（fire-and-forget）
  void loadDecisionChannelSettings().catch(() => undefined);
  if (assembled) return;
  assembled = true;

  const state = createDecisionArbiterState();
  watch(
    () => getDecisionChannelSettings().maxConcurrency,
    (limit) => setArbitrationConcurrency(state, limit),
    { immediate: true }
  );
  const arbiter = createDecisionArbiter({
    state,
    getChannelSettings: () => getDecisionChannelSettings(),
    getArbitrationConfig: (agentId) => resolveArbitrationConfig(agentId),
    getProfileById: (profileId) => useLlmProfiles().getProfileById(profileId),
    callLlm: (options) => useLlmRequest().sendRequest(options),
    getConversation: (ctx) => {
      if (!ctx.sessionId) return undefined;
      try {
        return buildApprovalConversation(
          useLlmChatStore().getActivePathBySessionId(ctx.sessionId)
        );
      } catch {
        return undefined;
      }
    },
    getRecentUserMessage: (ctx) =>
      getRecentUserMessage(
        ctx.sessionId,
        getDecisionChannelSettings().engine === "llm" ? 16_001 : 400
      ),
  });

  setApprovalArbiter(arbiter);
  logger.info("窗口审批仲裁器已装配");
}
