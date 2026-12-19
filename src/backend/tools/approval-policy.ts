// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import os from "node:os";
import { ApprovalSettingsRepository } from "./approval-settings";
import { configuredApprovalTimeoutMs } from "../../services/decision-arbiter/manual-timeout";
import { version } from "../../../package.json";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import {
  createDecisionArbiter,
  createDecisionArbiterState,
  setArbitrationConcurrency,
} from "../../services/decision-arbiter/core";
import type {
  ArbiterDecision,
  ArbitrationContext,
  DecisionArbitrationConfig,
} from "../../services/decision-arbiter/types";
import type {
  ToolApprovalPrompt,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
import type { AgentToolAdmission } from "./agent-policy";
import { ChatContextConfiguration } from "../chat/context-configuration";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/tools/approval");
export interface ToolApprovalReview {
  task: ToolTaskSnapshot;
  prompt: ToolApprovalPrompt;
  admission: AgentToolAdmission;
}
export interface ToolApprovalPolicy {
  getManualTimeout?(signal: AbortSignal): Promise<number | null>;
  review(
    input: ToolApprovalReview,
    signal: AbortSignal
  ): Promise<ArbiterDecision>;
}
/** One cooldown/concurrency owner; each review holds its own saved channel/model snapshot. */
export class BackendToolApprovalPolicy implements ToolApprovalPolicy {
  private configuration: ChatContextConfiguration;
  private state = createDecisionArbiterState();
  constructor(
    root: string,
    private models: () => Pick<ChannelModelServices, "createScope"> | undefined,
    private settings = new ApprovalSettingsRepository(root)
  ) {
    this.configuration = new ChatContextConfiguration(root);
  }
  setMaxConcurrency(maxConcurrency: number): void {
    setArbitrationConcurrency(this.state, maxConcurrency);
  }
  async getManualTimeout(signal: AbortSignal): Promise<number | null> {
    const saved = await this.configuration.loadSettings(signal);
    const ui = saved.uiPreferences;
    return ui?.toolApprovalTimeoutEnabled === true
      ? configuredApprovalTimeoutMs(ui.toolApprovalTimeoutSeconds)
      : null;
  }
  review(
    { task, prompt, admission }: ToolApprovalReview,
    signal: AbortSignal
  ): Promise<ArbiterDecision> {
    const details = prompt.details;
    return this.reviewContext(
      {
        request: {
          requestId: task.approval!.id,
          toolId: task.toolId,
          methodName: task.method,
          toolName: task.toolId,
          rawBlock: "",
          args: {},
        },
        source: "background",
        forceApproval: prompt.kind !== "tool",
        effectiveArgs:
          prompt.kind === "tool"
            ? (details.args as Record<string, unknown>)
            : details,
        toolDescription:
          typeof details.description === "string"
            ? details.description
            : prompt.title,
        sessionId: task.owner?.sessionId,
        agentId: admission.agent.id,
        recentUserMessage: admission.recentUserMessage,
        conversation: admission.conversation,
        requestedAt: task.approval!.requestedAt,
      },
      admission.policy.decisionArbitration!,
      task.id,
      signal
    );
  }

  async reviewContext(
    context: ArbitrationContext,
    policy: DecisionArbitrationConfig,
    taskId: string,
    signal: AbortSignal
  ): Promise<ArbiterDecision> {
    let scope:
      Awaited<ReturnType<ChannelModelServices["createScope"]>> | undefined;
    try {
      signal.throwIfAborted();
      const { config: settings } = await this.settings.read(signal);
      this.setMaxConcurrency(settings.maxConcurrency);
      if (!settings.model) throw new Error("审批模型设置无效，请重新保存");
      const models = this.models();
      if (!models) throw new Error("后台审批模型服务尚未连接");
      scope = await models.createScope({
        signal,
        headers: {
          appName: "AIO Hub",
          appVersion: version,
          userAgent: `AIOHub/${version}`,
          secChUa: '"AIO Hub"',
          secChUaPlatform: os.platform(),
          acceptLanguage: Intl.DateTimeFormat().resolvedOptions().locale,
        },
      });
      signal.throwIfAborted();
      const profiles = scope.getProfiles();
      const modelScope = scope;
      const callContext = {
        toolId: context.request.toolId,
        purpose: "decision",
        sessionId: context.sessionId,
        agentId: context.agentId,
        taskId,
      };
      const arbiter = createDecisionArbiter({
        state: this.state,
        logger: {
          ...logger,
          error: (message, error, details) =>
            logger.error(message, { error, details }),
        },
        getChannelSettings: () => ({
          ...settings,
          maxConcurrency: this.state.maxConcurrency,
        }),
        getArbitrationConfig: () => policy,
        getProfileById: (id) => profiles.find((profile) => profile.id === id),
        callLlm: (options) => modelScope.sendRequest(options, callContext),
        callSystemOne: async (profile, options) => {
          const response = await modelScope.sendRequest(
            {
              profileId: profile.id,
              modelId: options.model,
              requestId: options.requestId,
              decisionInput: {
                state: options.state,
                questions: options.questions,
                assets: options.assets,
                longContext: options.longContext,
                extensions: options.extensions,
              },
              timeout: options.timeoutMs,
              signal: options.signal,
            },
            callContext
          );
          if (!response.decision) throw new Error("审批模型未返回结构化决策");
          return {
            ...response.decision,
            channelExecution: response.channelExecution,
          };
        },
      });
      return await arbiter.arbitrate(context, signal);
    } catch (error) {
      signal.throwIfAborted();
      logger.warn("后台审批模型不可用，转人工", error);
      return {
        action: "escalate",
        reason: "审批模型暂时不可用，请人工确认",
        audit: null,
      };
    } finally {
      await scope?.dispose();
    }
  }
}
