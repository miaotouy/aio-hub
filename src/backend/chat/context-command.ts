// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { normalizeDocument } from "./document";
import { isThinkingOverride } from "../../shared/chat/parameter-config";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ChatContextPreviewCommand } from "../../shared/runtime/chat-context";
import { isEntityId } from "../../shared/runtime/entity-id";
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export class ChatContextError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ChatContextError";
  }
}
function invalid(): never {
  throw new ChatContextError(
    "INVALID_ARGUMENTS",
    "上下文预览参数无效，请重新打开预览"
  );
}
const keys = (value: Record<string, unknown>, allowed: string[]) => {
  if (Object.keys(value).some((key) => !allowed.includes(key))) invalid();
};
export function contextRequestId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 128 ||
    /[\x00-\x1f]/.test(value)
  )
    invalid();
  return value as string;
}
/** Keep display input outside command validation and durable operation identity. */
export function takeChatTheme(value: unknown) {
  if (!object(value) || !("themeVariables" in value))
    return { command: value, themeVariables: undefined };
  const { themeVariables, ...command } = value;
  if (
    !object(themeVariables) ||
    Object.keys(themeVariables).length > 4096 ||
    Object.entries(themeVariables).some(
      ([name, v]) =>
        !name.startsWith("--") ||
        name.length > 256 ||
        typeof v !== "string" ||
        v.length > 4096
    )
  )
    throw new ChatContextError("INVALID_ARGUMENTS", "聊天主题变量格式无效");
  return { command, themeVariables: themeVariables as Record<string, string> };
}
/** Transient input is explicit; saved identities and settings are resolved by the owner. */
export function validateContextPreview(
  value: unknown
): ChatContextPreviewCommand {
  if (!object(value)) invalid();
  const data = value as Record<string, unknown>;
  keys(data, [
    "requestId",
    "sessionId",
    "expectedSessionRevision",
    "targetNodeId",
    "replyNodeId",
    "agent",
    "parameterOverrides",
    "pendingInput",
    "purpose",
    "draft",
  ]);
  contextRequestId(data.requestId);
  if (!isEntityId(data.sessionId) || !isEntityId(data.targetNodeId)) invalid();
  if (
    data.expectedSessionRevision !== undefined &&
    (!Number.isSafeInteger(data.expectedSessionRevision) ||
      (data.expectedSessionRevision as number) < 1)
  )
    invalid();
  if (data.draft !== undefined) {
    if (
      !object(data.draft) ||
      data.draft.id !== data.sessionId ||
      data.expectedSessionRevision !== undefined
    )
      invalid();
    data.draft = normalizeDocument(data.draft as unknown as SessionDocument);
  }
  if (data.agent !== undefined) {
    if (!object(data.agent)) invalid();
    const agent = data.agent as Record<string, unknown>;
    keys(agent, ["id", "expectedRevision"]);
    if (
      !isEntityId(agent.id) ||
      (agent.expectedRevision !== undefined &&
        (!Number.isSafeInteger(agent.expectedRevision) ||
          (agent.expectedRevision as number) < 1))
    )
      invalid();
  }
  if (data.purpose !== undefined && data.purpose !== "statistics") invalid();
  if (
    data.replyNodeId !== undefined &&
    (!isEntityId(data.replyNodeId) ||
      data.pendingInput !== undefined ||
      data.purpose !== undefined)
  )
    invalid();
  if (data.parameterOverrides !== undefined && !object(data.parameterOverrides))
    invalid();
  if (data.pendingInput !== undefined) {
    if (!object(data.pendingInput)) invalid();
    const input = data.pendingInput as Record<string, unknown>;
    keys(input, [
      "text",
      "originalText",
      "attachments",
      "virtualAttachments",
      "temporaryModel",
      "sessionMentions",
      "thinkingOverride",
      "enableMacroParsing",
    ]);
    for (const field of ["text", "originalText"])
      if (
        input[field] !== undefined &&
        (typeof input[field] !== "string" ||
          (input[field] as string).length > 4 * 1024 * 1024)
      )
        invalid();
    if (
      input.thinkingOverride != null &&
      !isThinkingOverride(input.thinkingOverride)
    )
      invalid();
    if (
      input.enableMacroParsing !== undefined &&
      typeof input.enableMacroParsing !== "boolean"
    )
      invalid();
    if (input.temporaryModel !== undefined && input.temporaryModel !== null) {
      const model = input.temporaryModel;
      if (
        !object(model) ||
        !isEntityId(model.profileId) ||
        typeof model.modelId !== "string" ||
        !model.modelId ||
        model.modelId.length > 1024
      )
        invalid();
    }
    for (const field of ["attachments", "virtualAttachments"]) {
      if (input[field] === undefined) continue;
      if (
        !Array.isArray(input[field]) ||
        (input[field] as unknown[]).length > 256
      )
        invalid();
      for (const item of input[field] as unknown[]) {
        if (!object(item) || typeof item.id !== "string" || !item.id) invalid();
        if (field === "attachments") {
          if (
            !["image", "audio", "video", "document", "other"].includes(
              String(item.type)
            ) ||
            typeof item.name !== "string" ||
            typeof item.mimeType !== "string" ||
            typeof item.path !== "string"
          )
            invalid();
          if (
            item.inlineData !== undefined &&
            (!object(item.inlineData) ||
              typeof item.inlineData.base64 !== "string" ||
              typeof item.inlineData.mimeType !== "string")
          )
            invalid();
        } else if (
          item.kind !== "text" ||
          typeof item.title !== "string" ||
          typeof item.text !== "string"
        )
          invalid();
      }
    }
  }
  if (JSON.stringify(data).length > 32 * 1024 * 1024) invalid();
  return structuredClone(data) as unknown as ChatContextPreviewCommand;
}
