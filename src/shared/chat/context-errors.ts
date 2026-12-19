// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

/** Dependencies required by configured context. Dispatch must stop when they fail. */
export class ContextDependencyError extends Error {
  readonly code = "CONTEXT_DEPENDENCY_FAILED";
  readonly cause?: unknown;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.cause = options?.cause;
    this.name = "ContextDependencyError";
  }
}

/** The analyzer may omit the bytes but keep the attachment for token estimates. */
export class AttachmentSizeError extends ContextDependencyError {}
