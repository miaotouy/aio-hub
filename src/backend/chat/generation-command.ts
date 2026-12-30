// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatGenerationCommand } from "../../shared/runtime/chat-generation";
import { relayId } from "../../shared/runtime/relay";
import { normalizeKnowledgeReference } from "../../shared/knowledge/reference";
import { normalizeVirtualAttachments } from "../../shared/chat/virtual-attachments";
import { assertArguments } from "../tools/types";
import { fail, identity } from "./document";
import { isThinkingOverride } from "../../shared/chat/parameter-config";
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
          "retryToolReply",
          "nativeReparseRequestIds",
          "input",
          "relayProfileId",
          "queueMode",
          "branchQueue",
          "composer",
          "agent",
          "modelOverride",
          "thinkingOverride",
          "delegationDepth",
        ].includes(key)
    ) ||
    typeof input.operationId !== "string" ||
    !input.operationId ||
    input.operationId.length > 128 ||
    !["send", "reply", "continue", "reparse"].includes(input.mode) ||
    !Number.isSafeInteger(input.expectedSessionRevision) ||
    input.expectedSessionRevision < 1
  )
    fail("INVALID_CHAT_GENERATION", "生成请求格式无效，请重新发送");
  if (
    input.delegationDepth !== undefined &&
    (!Number.isSafeInteger(input.delegationDepth) ||
      input.delegationDepth < 0 ||
      input.delegationDepth > 32)
  )
    fail("INVALID_CHAT_GENERATION", "子智能体派发深度无效");
  identity(input.sessionId);
  if (input.relayProfileId !== undefined) {
    identity(input.relayProfileId);
    if (
      input.mode !== "send" ||
      !relayId(input.relayProfileId) ||
      input.branchQueue ||
      input.queueMode !== "chained" ||
      input.input?.enableMacroParsing !== false
    )
      fail("INVALID_CHAT_INPUT", "请使用独立接力档案与明确的发送位置");
  }
  if (
    input.thinkingOverride !== undefined &&
    !isThinkingOverride(input.thinkingOverride)
  )
    fail("INVALID_CHAT_GENERATION", "思考参数无效，请重新选择");
  if (
    input.retryToolReply !== undefined &&
    (typeof input.retryToolReply !== "boolean" || input.mode !== "reply")
  )
    fail("INVALID_CHAT_GENERATION", "补答参数无效，请重新发起");
  identity(input.targetNodeId);
  if (input.nativeReparseRequestIds !== undefined) {
    const ids = input.nativeReparseRequestIds;
    if (input.mode !== "reparse" || !Array.isArray(ids) || !ids.length ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== "string" || !id.trim()))
      fail("INVALID_CHAT_GENERATION", "请选择需要重新执行的工具调用");
  }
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
  if (input.mode === "send") {
    assertArguments(input.input);
    const draft = input.input;
    if (
      input.composer !== undefined &&
      (!input.branchQueue ||
        typeof input.composer?.followTail !== "boolean" ||
        typeof input.composer.path !== "string" ||
        !/^[a-f0-9]{64}$/.test(input.composer.path))
    )
      fail("INVALID_CHAT_INPUT", "发送分支信息无效");
    if (
      input.branchQueue !== undefined &&
      typeof input.branchQueue !== "boolean"
    )
      fail("INVALID_CHAT_INPUT", "排队参数无效");
    if (
      input.queueMode !== undefined &&
      !["combined", "chained"].includes(input.queueMode)
    )
      fail("INVALID_CHAT_INPUT", "排队方式无效，请重新选择");
    if (
      Object.keys(draft).some(
        (key) =>
          ![
            "text",
            "attachmentIds",
            "virtualAttachments",
            "enableMacroParsing",
            "knowledgeReference",
            "sessionMentions",
          ].includes(key)
      ) ||
      typeof draft.text !== "string" ||
      draft.text.length > 4 * 1024 * 1024 ||
      (draft.enableMacroParsing !== undefined &&
        typeof draft.enableMacroParsing !== "boolean") ||
      (draft.attachmentIds !== undefined &&
        (!Array.isArray(draft.attachmentIds) ||
          draft.attachmentIds.length > 256))
    )
      fail("INVALID_CHAT_INPUT", "消息内容无效，请检查后重新发送");
    for (const id of draft.attachmentIds ?? []) identity(id);
    if (
      new Set(draft.attachmentIds).size !== (draft.attachmentIds?.length ?? 0)
    )
      fail("INVALID_CHAT_INPUT", "附件重复，请重新选择");
    const knowledgeReference =
      draft.knowledgeReference === undefined
        ? undefined
        : normalizeKnowledgeReference(draft.knowledgeReference);
    if (
      draft.knowledgeReference !== undefined &&
      (!knowledgeReference ||
        !draft.text.trim() ||
        knowledgeReference.libraryIds.length > 256)
    )
      fail("INVALID_CHAT_INPUT", "请填写 Knowledge 查询问题并选择资料库");
    const virtual = normalizeVirtualAttachments(draft.virtualAttachments);
    if (!draft.text.trim() && !draft.attachmentIds?.length && !virtual.length)
      fail("INVALID_CHAT_INPUT", "请填写消息或添加附件");
    if (JSON.stringify(draft).length > 32 * 1024 * 1024)
      fail("INVALID_CHAT_INPUT", "消息内容过大，请拆分后发送");
    return {
      ...structuredClone(input),
      input: {
        ...structuredClone(draft),
        ...(knowledgeReference ? { knowledgeReference } : {}),
        ...(draft.virtualAttachments ? { virtualAttachments: virtual } : {}),
      },
    };
  }
  if (
    input.input !== undefined ||
    input.queueMode !== undefined ||
    input.branchQueue !== undefined ||
    input.composer !== undefined
  )
    fail("INVALID_CHAT_INPUT", "该操作使用已保存的消息，请重新发起");
  return structuredClone(input);
}
