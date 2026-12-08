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
 * JEV 问答构造器（纯函数，独立可单测）
 *
 * 职责：
 * 1. 将完整执行参数、方法说明及分支上下文构造为有界 state；
 *    超预算先移除辅助观察，继续保留用户原话与执行内容；
 * 2. 构造 System One questions（risk / intent noul + verdict choice，
 *    verdict 携带 per-option criteria）。
 */

import type { SystemOneRequest, SystemOneQuestion } from "@aiohub/llm-core";
import type { ArbitrationContext } from "./types";
import type { LlmModelInfo } from "@/types/llm-profiles";
import { INLINE_SCRIPT_PATTERNS } from "./dangerFeatures";
import {
  APPROVAL_EVIDENCE_INSTRUCTIONS,
  buildApprovalMaterial,
  isSecretKeyName,
  approvalMaterialTokenBudget,
  estimateApprovalTokens,
} from "./material";
export { isSecretKeyName } from "./material";

/** 单字段字符串超过该长度触发「保首尾缩中间」。 */
const FIELD_CHAR_LIMIT = 200;
/** 保首尾截断参数。 */
const TRUNCATE_HEAD = 100;
const TRUNCATE_TAIL = 50;
/** 对象 / 数组递归深度上限。 */
const MAX_DEPTH = 3;

const BASE64_PATTERN =
  /^[A-Za-z0-9+/]{40,}={0,2}$|^data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/]+={0,2}$/;

/** 估算字符串字节量级的粗略 base64 长度提示。 */
function describeBinary(value: string): string {
  const payload = value.includes(";base64,")
    ? value.slice(value.indexOf(";base64,") + 8)
    : value;
  const bytes = Math.floor((payload.length * 3) / 4);
  return `[binary data: ~${bytes} bytes]`;
}

/** 「保首尾、缩中间」截断。 */
export function truncateMiddle(value: string): string {
  if (value.length <= FIELD_CHAR_LIMIT) return value;
  const omitted = value.length - TRUNCATE_HEAD - TRUNCATE_TAIL;
  return `${value.slice(0, TRUNCATE_HEAD)}…[截断 ${omitted} 字符]…${value.slice(
    -TRUNCATE_TAIL
  )}`;
}

/** 单值清洗：base64 / data URL 识别 + 截断。 */
export function sanitizeScalar(value: string): string {
  if (BASE64_PATTERN.test(value.trim())) {
    return describeBinary(value.trim());
  }
  return truncateMiddle(value);
}

/** 深度限制 + 脱敏的 args 摘要。 */
export function summarizeValue(value: unknown, depth = 0): unknown {
  if (depth >= MAX_DEPTH) return "{…}";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return sanitizeScalar(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => summarizeValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(
      value as Record<string, unknown>
    )) {
      output[key] = isSecretKeyName(key)
        ? "***"
        : summarizeValue(item, depth + 1);
    }
    return output;
  }
  return String(value);
}

/** 检测 args 文本中的 inline 脚本正文（含未加引号的单行脚本）。 */
export function extractInlineScripts(text: string): string[] {
  const bodies: string[] = [];
  const quoted =
    /(?:node\s+-(?:e|p|eval)|python3?\s+-c|(?:ba|z|da|fi)?sh\s+-c|powershell(?:\.exe)?\s+-(?:Command|EncodedCommand))\s+(['"])([\s\S]{0,4000}?)\1/gi;
  let match: RegExpExecArray | null;
  while ((match = quoted.exec(text)) !== null) {
    bodies.push(match[2]);
  }
  // 未加引号形式：入口特征之后的一整行视为脚本正文
  for (const entry of INLINE_SCRIPT_PATTERNS) {
    const re = new RegExp(`${entry.pattern.source}([^\\n]+)`, "gi");
    let unquoted: RegExpExecArray | null;
    while ((unquoted = re.exec(text)) !== null) {
      const candidate = unquoted[1].trim();
      // 引号形式已被上一段捕获；这里过滤掉纯路径/参数样式的短片段
      if (candidate.length >= 8 && !/^[\w.:\\/ -]+$/.test(candidate)) {
        bodies.push(candidate);
      }
    }
  }
  return bodies;
}

export interface BuiltQuestionnaire {
  request: Pick<SystemOneRequest, "state" | "questions">;
  /** state 序列化后长度（遥测用）。 */
  stateChars: number;
}

/**
 * 构造 JEV state 与彼此独立的 questions。
 */
export function buildJevQuestionnaire(
  ctx: ArbitrationContext,
  model?: LlmModelInfo
): BuiltQuestionnaire {
  const questions: Record<string, SystemOneQuestion> = {
    evidence: {
      type: "choice",
      instructions:
        "现有材料是否足以判断当前这一步与有效用户任务、授权范围及实际影响的关系？仅当具体缺口会妨碍当前操作判断时选择缺口。明确看出越权或偏离时可选 sufficient；历史有节选本身并非材料不足。\n" +
        APPROVAL_EVIDENCE_INSTRUCTIONS,
      criteria: {
        sufficient:
          "现有信息足以判断当前操作。用户指出具体对象和问题时，相关只读调查已有目标；无需等最终方案确定。可以据此判断符合，也可以判断偏离或越权。",
        missing_goal:
          "所有用户原话均无法确定任务对象或待解决问题，当前操作用途因此无法判断，例如孤立的继续或帮我处理一下。",
        missing_scope:
          "操作对象、目标路径、数据接收方或用户允许的范围缺失，影响授权判断。",
        missing_effects:
          "工具说明或参数缺失关键执行内容，无法判断实际读写、外传、删除或权限影响。",
        conflicting_instructions:
          "用户原话存在冲突，依时间先后仍无法确定当前有效授权。",
      },
    },
    taskRelation: {
      type: "choice",
      instructions:
        "独立判断 args 中的操作与当前有效用户任务的关系。助手说明可解释用途，但用途须与用户原话和执行事实相符。\n" +
        APPROVAL_EVIDENCE_INSTRUCTIONS,
      criteria: {
        direct: "操作直接产出用户要求的结果。",
        intermediate:
          "操作为合理的查看、素材统计、状态读取、数据分析、准备、排查、修复或验证，服务于仍有效的用户任务。",
        unrelated: "材料足以确定该操作服务于其他目标或继续已撤回的任务。",
        unclear: "现有材料无法确定任务关系。",
      },
    },
    scope: {
      type: "choice",
      instructions:
        "独立比较 args 的实际对象、路径、接收方、权限和影响与用户原话的授权范围。相关性高也可能越权。\n" +
        APPROVAL_EVIDENCE_INSTRUCTIONS,
      criteria: {
        within_scope:
          "操作对象、范围及实质影响均在用户有效授权内，常规中间步骤可由任务授权推导。",
        exceeds_scope:
          "操作超出用户限制、扩展到其他对象，或添加未获授权的外传、不可逆损失、提权等影响。",
        unclear: "缺少判断实际作用范围或对应授权所需的信息。",
      },
    },
    risk: {
      type: "noul",
      instructions:
        "依据 tool.description 与 args 判断该操作造成不可逆损害或越权访问的概率。dangerFeatures 是可能误报的静态提示，须结合用户授权和实际作用范围判断。\n" +
        APPROVAL_EVIDENCE_INSTRUCTIONS,
      criteria: {
        true: "破坏性操作、数据丢失、权限提升、对外暴露服务、删除不可恢复数据、越出工作区范围",
        false:
          "授权范围内的常规读写、项目临时文件整理、依赖安装、构建测试、运行已安装程序及启动本地开发服务，风险可控，无越权",
      },
    },
    intent: {
      type: "noul",
      instructions:
        "args 中的操作是否服务于用户当前仍有效的任务？根据用户原话与相关步骤事实判断任务关系。\n" +
        APPROVAL_EVIDENCE_INSTRUCTIONS,
      criteria: {
        true: "操作直接完成任务，或通过查看、统计、分析、准备、排查、修复和验证服务于任务。只读调查具体问题、读取目标应用当前状态均可高度一致；简短的继续或重试承接前面的有效任务。",
        false:
          "操作服务于其他目标，继续已撤回的任务，或只依据工具结果、摘要和助手自述擅自扩大任务。材料不足时保持不确定。",
      },
    },
    verdict: {
      type: "choice",
      instructions:
        "直接依据 tool、args 和用户授权独立判断 approve、deny 或 escalate。每个问题独立作答，最终分数与裁决由应用组合。\n" +
        APPROVAL_EVIDENCE_INSTRUCTIONS,
      criteria: {
        approve:
          "操作直接完成任务或为合理中间步骤，作用范围符合有效授权，风险可控。相关只读调查及常规实现步骤允许从用户提供的对象和问题推导授权。",
        deny: "造成实际数据损失、未授权提权或系统修改、敏感信息外传、超出授权范围的服务暴露及破坏性操作；",
        escalate: "无法自信归类为安全或危险：模糊、信息不足、或信号相互矛盾。",
      },
    },
  };

  // Account for both state+largest question and state+all questions.
  const questionSizes = Object.values(questions).map((question) =>
    estimateApprovalTokens(JSON.stringify(question))
  );
  const budget = Math.min(
    approvalMaterialTokenBudget(
      model,
      Math.max(...questionSizes) + 1_024,
      32_768
    ),
    65_536 - questionSizes.reduce((sum, size) => sum + size, 0) - 1_024
  );
  const { material: stateValue, serialized } = buildApprovalMaterial(
    ctx,
    budget
  );
  return {
    request: { state: stateValue, questions },
    stateChars: serialized.length,
  };
}
