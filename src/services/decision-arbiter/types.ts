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
 * 工具审批决策仲裁服务类型定义
 *
 * 定位：在「需要审批」与「弹人工」之间插入一个可选的决策模型仲裁环节。
 * 全部类型保持零依赖（不依赖 Pinia / Tauri），便于纯逻辑单测。
 */

import type { ParsedToolRequest } from "@/shared/tool-calling/types";
import type { ApprovalConversationContext } from "../../shared/chat/approval-context";

/** 审批请求来源，用于外部来源隔离（红线 5）。 */
export type ArbitrationSource =
  | "orchestrator"
  | "vcp-log"
  | "vcp-node"
  | "vcp-file-transfer"
  | "sync"
  | "external-agent"
  | "background";

/** 审批引擎；旧配置默认使用 JEV。 */
export type DecisionEngine = "jev" | "llm";

export interface ApprovalAssessment {
  evidence:
    | "sufficient"
    | "missing_goal"
    | "missing_scope"
    | "missing_effects"
    | "conflicting_instructions";
  taskRelation: "direct" | "intermediate" | "unrelated" | "unclear";
  scope: "within_scope" | "exceeds_scope" | "unclear";
}

/** 普通 LLM 的离散风险与授权评估，独立于 JEV 概率阈值。 */
export interface LlmApprovalAssessment {
  action: ArbiterAction;
  riskLevel: "low" | "medium" | "high";
  matchesUserIntent: boolean;
  explicitlyAuthorized: boolean;
  reason: string;
  /** 新请求要求独立判断；历史审计可缺省。 */
  assessment?: ApprovalAssessment;
}

/** 仲裁最终裁决动作。 */
export type ArbiterAction = "approve" | "deny" | "escalate";

/**
 * 仲裁输入上下文。
 *
 * request 直接复用 ParsedToolRequest，requestId 即消息卡片携带的 id
 * （红线 7 契约：arbitrationStates / auditRecords 均以此为主键）。
 */
export interface ArbitrationContext {
  request: ParsedToolRequest;
  /** 请求来源，外部来源默认只允许 escalate/deny。 */
  source: ArbitrationSource;
  /** 执行器完成默认值合并和类型转换后的实际参数。 */
  effectiveArgs?: Record<string, unknown>;
  /** 工具注册元数据中的方法说明。 */
  toolDescription?: string;
  /** 是否按强制审批要求审核（工具策略或静态风险命中）。 */
  forceApproval: boolean;
  /** 静态检测命中的风险提示；激进模式由审批模型结合实际作用范围判断。 */
  dangerFeatures?: string[];
  /** 发起请求所属会话 ID（审批上下文按会话隔离，外部请求无对应会话时不读用户消息）。 */
  sessionId?: string;
  /** 发起会话绑定的 Agent，用于解析 Agent 级仲裁配置。 */
  agentId?: string;
  /** Agent 显示名，用于审批上下文摘要。 */
  agentName?: string;
  /** 最近一条用户消息摘要，用于用户意图评估。 */
  recentUserMessage?: string;
  /** Branch-scoped original instructions and separately labeled supporting activity. */
  conversation?: ApprovalConversationContext;
  /** 发起时间戳（ms）。 */
  requestedAt?: number;
}

/** JEV answers 快照，用于 UI 展示与审计。 */
export interface ArbiterAnswerSnapshot {
  assessment?: ApprovalAssessment;
  assessmentConfidence?: Record<keyof ApprovalAssessment, number>;
  /** risk noul 概率（0~1），解析失败为 null。 */
  risk: number | null;
  /** intent noul 概率（0~1），解析失败为 null。 */
  intent: number | null;
  /** verdict choice 结论。 */
  verdict: string | null;
  /** verdict confidence（0~1），解析失败为 null。 */
  confidence: number | null;
}

/** 审计信息旁路对象（红线 7：不改 ToolApprovalResult 字符串契约）。 */
export interface ArbiterAuditInfo {
  origin: "rule" | "jev" | "llm" | "manual" | "timeout" | "cancelled";
  /**
   * 模型仲裁快照。
   *
   * origin = "jev" / "llm" 时为本次裁决证据；origin 为 manual / timeout / cancelled
   * 时表示该请求此前升级人工时保留的仲裁证据（最终处理来源与模型证据
   * 分别保留，供任务审计回放升级人工的依据）。
   */
  arbiter?: {
    /** 历史快照缺省时按 JEV 解释。 */
    engine?: DecisionEngine;
    llm?: LlmApprovalAssessment;
    /** 本次 Jev 审核的放行条件，riskMax 已计入强制审批上限。 */
    thresholds?: {
      riskMax: number;
      denyRiskMin: number;
      intentMin: number;
      confidenceMin: number;
    };
    assessment?: ApprovalAssessment;
    assessmentConfidence?: Record<keyof ApprovalAssessment, number>;
    action: ArbiterAction;
    model: string;
    /** 端到端仲裁耗时（ms），含重试。 */
    durationMs: number;
    risk: number | null;
    intent: number | null;
    verdict: string | null;
    confidence: number | null;
    /** 裁决原因（evaluator 产出的可读说明）。 */
    reason: string;
    /** 是否为渠道降级（fail-closed escalate）。 */
    degraded: boolean;
  };
}

/** 仲裁结果。 */
export interface ArbiterDecision {
  engine?: DecisionEngine;
  action: ArbiterAction;
  /** 裁决原因（人类可读，用于审批条与审计）。 */
  reason: string;
  /** 审计快照，escalate 时也保留（供浮窗展示 JEV 建议与证据）。 */
  audit: ArbiterAuditInfo["arbiter"] | null;
  /** state 摘要长度等遥测信息。 */
  telemetry?: {
    stateChars: number;
    retried: boolean;
  };
}

/** 仲裁等待态，与消息卡片共享的响应式状态。 */
export type ArbitrationState =
  "arbitrating" | "escalated" | "auto-approved" | "auto-denied";

/**
 * 智能体级审批策略与 JEV 问答阈值（ToolCallConfig 扩展）。
 * 所有阈值用户可配，默认取保守值（宁可多升级人工）。
 */
export interface DecisionArbitrationConfig {
  enabled: boolean;
  /** gray-zone：强制审批跳过仲裁；aggressive：强制审批也由模型审核（更严要求）。 */
  mode: "gray-zone" | "aggressive";
  autoRiskThreshold: number;
  denyRiskThreshold: number;
  intentThreshold: number;
  confidenceThreshold: number;
  /** 仅 aggressive 模式生效。 */
  forceApprovalRiskThreshold: number;
  /** VCP 等外部来源是否允许自动 approve（默认 false，红线 5）。 */
  autoApproveExternalSources: boolean;
}

export const DEFAULT_DECISION_ARBITRATION_CONFIG: DecisionArbitrationConfig = {
  enabled: false,
  mode: "gray-zone",
  autoRiskThreshold: 0.6,
  denyRiskThreshold: 0.8,
  intentThreshold: 0.6,
  confidenceThreshold: 0.7,
  forceApprovalRiskThreshold: 0.55,
  autoApproveExternalSources: false,
};

/** 全局审批模型设置，由独立的审批模型设置弹窗编辑。 */
export interface DecisionChannelSettings {
  engine: DecisionEngine;
  /** 普通 LLM 的补充审批规则。 */
  llmInstructions?: string;
  /** 审批模型所属渠道，null 表示未配置；运行时按引擎检查模型能力。 */
  profileId: string | null;
  /** 模型 ID，默认 jev-latest。 */
  model: string;
  /** 单次仲裁总超时预算（含重试），默认 8000ms。 */
  timeoutMs: number;
  /** 所有智能体共用的审核并发上限，默认 3。 */
  maxConcurrency: number;
  /** 仅对 429/529/网络错误重试，默认 1。 */
  maxRetries: number;
}

export const DEFAULT_DECISION_CHANNEL_SETTINGS: DecisionChannelSettings = {
  engine: "jev",
  llmInstructions: "",
  profileId: null,
  model: "jev-latest",
  timeoutMs: 8_000,
  maxConcurrency: 3,
  maxRetries: 1,
};

/** 判定来源是否为外部（VCP / 跨窗口同步）。 */
export function isExternalSource(source: ArbitrationSource): boolean {
  return source !== "orchestrator" && source !== "background";
}

/**
 * 审批仲裁器契约（§2.3 收口点依赖注入）。
 *
 * store 侧仅依赖此接口，不感知渠道与配置细节；
 * 宿主（llm-chat）用 createDecisionArbiter() 装配。
 */
export interface ApprovalArbiter {
  arbitrate(
    ctx: ArbitrationContext,
    signal?: AbortSignal
  ): Promise<ArbiterDecision>;
  /**
   * 快速判定该请求是否启用仲裁。
   *
   * store 在写入 `arbitrating` 等待态之前调用：返回 false 时直接进入原有人工
   * 审批流程，不再产生「等待 AI 审核」的假状态。省略时视为启用（兼容仅实现
   * arbitrate 的测试替身）。
   */
  isArbitrationEnabled?(ctx: ArbitrationContext): boolean;
}
