// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { getKeyHealthActionForError } from "../key-health-policy";
import { waitForKeyOperation } from "../configuration/keyOperation";
import {
  executeChannelRequest,
  type LlmOperation,
  type ChannelExecution,
} from "@aiohub/llm-core";
import { snapshotTarget, type CallObservation } from "./callObservation";
import type { TransportObserver } from "@aiohub/llm-core";
import type { LlmProfile } from "../../types/llm-profiles";
import type { ModelRequestPorts } from "./modelRequestExecutor";
import { ModelRequestCheckError } from "./modelRequestCheck";

export interface ConfiguredChannelRequest<R extends object> {
  profile: LlmProfile;
  modelId: string;
  operation: LlmOperation;
  signal?: AbortSignal;
  timeoutMs?: number;
  observation?: CallObservation;
  requestId?: string;
  execute: (
    profile: LlmProfile,
    modelId: string,
    signal: AbortSignal,
    timeoutMs: number,
    observer?: TransportObserver
  ) => Promise<R>;
}

export type ConfiguredChannelExecutor = <R extends object>(
  input: ConfiguredChannelRequest<R>
) => Promise<R & { channelExecution: ChannelExecution }>;

/** Channel scheduling and durable key health shared by renderer and Node hosts. */
export async function executeConfiguredChannelRequest<R extends object>(
  input: ConfiguredChannelRequest<R>,
  ports: Pick<
    ModelRequestPorts,
    "getProfiles" | "keys" | "onChannelExecution" | "resolveChannelCandidates"
  >
): Promise<R & { channelExecution: ChannelExecution }> {
  const { pickKey, reportSuccess, reportFailure } = ports.keys;
  const result = await executeChannelRequest({
    ...input,
    getProfiles: ports.getProfiles,
    onExecution: input.observation
      ? (execution) => {
          input.observation?.route(execution, input.signal);
          ports.onChannelExecution?.(execution);
        }
      : ports.onChannelExecution,
    resolveCandidates: ports.resolveChannelCandidates,
    execute: ({ profile, model, signal, timeoutMs }) => {
      const run = async (observer?: TransportObserver) => {
        const key = await waitForKeyOperation(() => pickKey(profile), signal);
        signal.throwIfAborted();
        try {
          const response = await input.execute(
            { ...profile, apiKeys: key ? [key] : [] },
            model.id,
            signal,
            timeoutMs,
            observer
          );
          if (key) await reportSuccess(profile.id, key);
          return response;
        } catch (error) {
          if (error instanceof ModelRequestCheckError) throw error;
          const action = getKeyHealthActionForError(error, signal);
          if (key && action !== "ignore" && action !== "success")
            await reportFailure(
              profile.id,
              key,
              error,
              action === "authentication-failure"
                ? { forceBroken: true }
                : action === "transient-failure"
                  ? { treatRateLimitAsImmediateBreak: false }
                  : action === "record-only"
                    ? { allowAutoDisable: false, countTowardThreshold: false }
                    : undefined
            );
          throw error;
        }
      };
      return input.observation
        ? input.observation.attempt(
            snapshotTarget(profile.id, model.id, profile, input.operation),
            input.requestId,
            signal,
            ({ observer }) =>
              run(observer) as Promise<
                R & import("../embedding-types").EmbeddingResponse
              >
          )
        : run();
    },
  });
  return { ...result.response, channelExecution: result.execution };
}
