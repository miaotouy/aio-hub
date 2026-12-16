// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { LlmProfile } from "../../types/llm-profiles";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";

export type BeforeModelRequest = (
  profile: LlmProfile,
  modelId: string
) => Promise<void>;

/** A local refusal is independent of upstream availability and key health. */
export class ModelRequestCheckError extends Error {
  readonly retryable = false;
}

export async function checkModelRequest(
  check: BeforeModelRequest,
  profile: LlmProfile,
  modelId: string,
  signal?: AbortSignal
) {
  try {
    await waitForOwnerOperation(() => check(profile, modelId), signal);
  } catch (error) {
    signal?.throwIfAborted();
    const reason =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "";
    throw new ModelRequestCheckError(
      "模型请求已拦截：" + (reason || "发送前检查失败")
    );
  }
}
