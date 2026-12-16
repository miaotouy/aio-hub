// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ApiKeyUnavailableError } from "./keyManager";
import type {
  ExecutionKeyCommand,
  KeyCommandReply,
  KeySelectionProfile,
  KeyFailureOptions,
} from "./keyProtocol";
/** Execution sees only selection and health operations, independent of owner transport. */
export function createKeyExecutionPort(
  call: (
    command: ExecutionKeyCommand
  ) => Promise<Pick<KeyCommandReply, "key" | "unavailable">>
) {
  return {
    pickKey: async (profile: KeySelectionProfile, sessionId?: string) => {
      const reply = await call({
        method: "pick",
        sessionId,
        profile: {
          id: profile.id,
          name: profile.name,
          apiKeys: profile.apiKeys,
          enabled: profile.enabled,
        },
      });
      if (reply.unavailable) {
        const error = reply.unavailable;
        throw new ApiKeyUnavailableError(
          error.message,
          error.reason,
          error.profileId,
          error.retryAt
        );
      }
      return reply.key;
    },
    reportSuccess: async (profileId: string, key: string) => {
      await call({
        method: "success",
        profileId,
        key,
      });
    },
    reportFailure: async (
      profileId: string,
      key: string,
      error: unknown,
      options?: KeyFailureOptions
    ) => {
      const detail = error as {
        message?: unknown;
        status?: unknown;
        statusCode?: unknown;
      } | null;
      await call({
        method: "failure",
        profileId,
        key,
        error: {
          message:
            typeof detail?.message === "string"
              ? detail.message
              : "模型请求失败",
          status:
            typeof detail?.status === "number" ? detail.status : undefined,
          statusCode:
            typeof detail?.statusCode === "number"
              ? detail.statusCode
              : undefined,
        },
        options,
      });
    },
  };
}
