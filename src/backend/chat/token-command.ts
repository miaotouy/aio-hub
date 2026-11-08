// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ChatTokenMetadataCommand,
  ChatInputTokensCommand,
} from "../../shared/runtime/chat-tokens";
import { isEntityId } from "../../shared/runtime/entity-id";
import { assertJson } from "../tools/types";
import { contextRequestId, ChatContextError } from "./context-command";
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function invalid(): never {
  throw new ChatContextError(
    "INVALID_ARGUMENTS",
    "Token 统计参数无效，请重新计算"
  );
}
export function validateInputTokens(value: unknown): ChatInputTokensCommand {
  assertJson(value);
  if (
    !object(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          "requestId",
          "sessionId",
          "agent",
          "modelId",
          "profileId",
          "text",
          "assetIds",
          "virtualAttachments",
          "enableMacroParsing",
        ].includes(key)
    )
  )
    invalid();
  contextRequestId(value.requestId);
  if (
    typeof value.text !== "string" ||
    Buffer.byteLength(value.text) > 32 * 1024 * 1024
  )
    invalid();
  for (const key of ["sessionId", "profileId"])
    if (value[key] !== undefined && !isEntityId(value[key])) invalid();
  if (
    value.modelId !== undefined &&
    (typeof value.modelId !== "string" ||
      !value.modelId ||
      value.modelId.length > 1024 ||
      /[\x00-\x1f]/.test(value.modelId))
  )
    invalid();
  if (value.agent !== undefined) {
    const agent = value.agent;
    if (
      !object(agent) ||
      Object.keys(agent).some(
        (key) => !["id", "expectedRevision"].includes(key)
      ) ||
      !isEntityId(agent.id) ||
      (agent.expectedRevision !== undefined &&
        (!Number.isSafeInteger(agent.expectedRevision) ||
          (agent.expectedRevision as number) < 1))
    )
      invalid();
  }
  if (
    value.enableMacroParsing !== undefined &&
    typeof value.enableMacroParsing !== "boolean"
  )
    invalid();
  if (
    value.assetIds !== undefined &&
    (!Array.isArray(value.assetIds) ||
      value.assetIds.length > 128 ||
      !value.assetIds.every(isEntityId))
  )
    invalid();
  if (
    value.virtualAttachments !== undefined &&
    (!Array.isArray(value.virtualAttachments) ||
      value.virtualAttachments.length > 128 ||
      value.virtualAttachments.some(
        (item) =>
          !object(item) ||
          Object.keys(item).some(
            (key) => !["id", "kind", "title", "text"].includes(key)
          ) ||
          !isEntityId(item.id) ||
          item.kind !== "text" ||
          typeof item.title !== "string" ||
          typeof item.text !== "string"
      ))
  )
    invalid();
  if (Buffer.byteLength(JSON.stringify(value)) > 32 * 1024 * 1024) invalid();
  return structuredClone(value) as unknown as ChatInputTokensCommand;
}

export function validateTokenMetadata(
  value: unknown
): ChatTokenMetadataCommand {
  if (
    !object(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          "requestId",
          "sessionId",
          "expectedSessionRevision",
          "nodeId",
        ].includes(key)
    )
  )
    invalid();
  contextRequestId(value.requestId);
  if (
    !isEntityId(value.sessionId) ||
    !Number.isSafeInteger(value.expectedSessionRevision) ||
    (value.expectedSessionRevision as number) < 1 ||
    (value.nodeId !== undefined && !isEntityId(value.nodeId))
  )
    invalid();
  return structuredClone(value) as unknown as ChatTokenMetadataCommand;
}
