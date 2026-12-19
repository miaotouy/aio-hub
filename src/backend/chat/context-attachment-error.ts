// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ContextDependencyError } from "../../shared/chat/context-errors";
import type { PipelineAttachment } from "../../shared/chat/pipeline-attachment";

export function attachmentDiagnostics(asset: PipelineAttachment) {
  const source = asset.source;
  return {
    assetId: asset.id,
    assetName: asset.name,
    assetType: asset.type,
    mimeType: asset.mimeType,
    declaredBytes: asset.size,
    sourceKind: source.kind,
    sourcePath: "path" in source ? source.path : undefined,
    agentId: source.kind === "agent-private" ? source.agentId : undefined,
    relativePath:
      source.kind === "agent-private" ? source.relativePath : undefined,
  };
}

/** Required attachments must be prepared before a request can be dispatched. */
export class ContextAttachmentError extends ContextDependencyError {
  readonly details;
  constructor(
    asset: PipelineAttachment,
    stage: string,
    cause: unknown,
    readBytes?: number
  ) {
    super(
      cause instanceof ContextDependencyError
        ? cause.message
        : `附件「${asset.name}」${stage}失败，请检查原文件及资产目录，或移除该附件后重试。`,
      { cause }
    );
    this.name = "ContextAttachmentError";
    this.details = { ...attachmentDiagnostics(asset), stage, readBytes };
  }
}
