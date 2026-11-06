// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmRequestOptions } from "./types";
type Input = NonNullable<LlmRequestOptions["decisionInput"]>;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
/** Shared admission and adapter validation; extensions cannot replace the selected binding or questionnaire. */
export function getDecisionInput(
  options: Pick<LlmRequestOptions, "decisionInput">
): Input {
  const input = options.decisionInput;
  if (
    !object(input) ||
    input.state === undefined ||
    !object(input.questions) ||
    !Object.keys(input.questions).length
  )
    throw new TypeError("结构化决策需要状态与至少一个问题");
  for (const question of Object.values(input.questions)) {
    if (
      !object(question) ||
      typeof question.type !== "string" ||
      !["noul", "choice", "score", "box"].includes(question.type) ||
      question.instructions === undefined
    )
      throw new TypeError("结构化决策问题格式无效");
    if (
      question.type === "choice" &&
      (!object(question.criteria) || !Object.keys(question.criteria).length)
    )
      throw new TypeError("结构化决策选择题需要选项");
    if (
      question.type === "score" &&
      (!Array.isArray(question.criteria) || !question.criteria.length)
    )
      throw new TypeError("结构化决策评分题需要评分标准");
  }
  if (
    (input.longContext !== undefined &&
      typeof input.longContext !== "boolean") ||
    (input.assets !== undefined && !object(input.assets)) ||
    (input.extensions !== undefined &&
      (!object(input.extensions) ||
        ["model", "state", "questions", "assets"].some(
          (key) => key in input.extensions!
        )))
  )
    throw new TypeError("结构化决策附加参数无效");
  return input as Input;
}
