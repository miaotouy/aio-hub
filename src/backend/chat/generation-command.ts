// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatGenerationCommand } from "../../shared/runtime/chat-generation";
import { assertArguments } from "../tools/types";
import { fail, identity } from "./document";
export function generationCommand(value: unknown): ChatGenerationCommand {
  assertArguments(value);
  const input = value as unknown as ChatGenerationCommand;
  if (
    Object.keys(input).some(
      (key) =>
        ![
          "operationId",
          "sessionId",
          "expectedSessionRevision",
          "targetNodeId",
          "mode",
          "agent",
          "modelOverride",
        ].includes(key)
    ) ||
    typeof input.operationId !== "string" ||
    !input.operationId ||
    input.operationId.length > 128 ||
    !["reply", "continue", "reparse"].includes(input.mode) ||
    !Number.isSafeInteger(input.expectedSessionRevision) ||
    input.expectedSessionRevision < 1
  )
    fail("INVALID_CHAT_GENERATION", "生成请求格式无效，请重新发送");
  identity(input.sessionId);
  identity(input.targetNodeId);
  assertArguments(input.agent);
  identity(input.agent.id);
  if (
    Object.keys(input.agent).some(
      (key) => !["id", "expectedRevision"].includes(key)
    ) ||
    (input.agent.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.agent.expectedRevision) ||
        input.agent.expectedRevision < 1))
  )
    fail("INVALID_CHAT_GENERATION", "智能体引用无效，请重新选择");
  if (input.modelOverride !== undefined) {
    assertArguments(input.modelOverride);
    if (
      Object.keys(input.modelOverride).some(
        (key) => !["profileId", "modelId"].includes(key)
      ) ||
      [input.modelOverride.profileId, input.modelOverride.modelId].some(
        (value) => typeof value !== "string" || !value || value.length > 512
      )
    )
      fail("INVALID_CHAT_GENERATION", "临时模型引用无效，请重新选择");
  }
  return structuredClone(input);
}
