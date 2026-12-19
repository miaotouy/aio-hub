// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { LlmRequestOptions, LlmResponse } from "../../../llm-apis/common";
import { isTimeoutError } from "../../../llm-apis/errors";
import type {
  SnapshotEpoch,
  ChatRequestAttemptSnapshot,
  SnapshotSource,
  SnapshotTransformation,
} from "../../../shared/chat/types/requestSnapshot";
import {
  limitUtf8,
  projectSnapshot,
  redactSnapshotText,
  snapshotHash,
} from "./request-snapshot-projection";
export interface SnapshotRecorderContext {
  signal?: AbortSignal;
  sessionId: string;
  requestId: string;
  triggerNodeId?: string;
  logicalProfileId: string;
  logicalModelId: string;
  isVcpTextChannel?: boolean;
  sources: Promise<SnapshotSource[]>;
  transformations?: Promise<SnapshotTransformation[]>;
  toolDelivery?: ChatRequestAttemptSnapshot["toolDelivery"];
  presetConditionSkips?: ChatRequestAttemptSnapshot["presetConditionSkips"];
  presetToolWarnings?: ChatRequestAttemptSnapshot["presetToolWarnings"];
  assistantNodeIds: () => string[];
  epoch: SnapshotEpoch;
}
export interface SnapshotRecorderPorts {
  repository: {
    save(
      attempt: ChatRequestAttemptSnapshot,
      epoch: SnapshotEpoch
    ): Promise<void>;
    reserve(
      sessionId: string,
      requestId: string,
      epoch: SnapshotEpoch
    ): number | Promise<number>;
  };
  reportError(error: unknown): void;
}
export function createPortableSnapshotRecorder(
  context: SnapshotRecorderContext,
  ports: SnapshotRecorderPorts
) {
  let latest: Promise<ChatRequestAttemptSnapshot> | undefined;
  const pending: Promise<unknown>[] = [];
  function save(promise: Promise<ChatRequestAttemptSnapshot>) {
    const task = promise
      .then((snapshot) => ports.repository.save(snapshot, context.epoch))
      .catch(ports.reportError);
    pending.push(task);
  }
  const capture: NonNullable<LlmRequestOptions["requestCapture"]> = (route) => {
    let active: Promise<ChatRequestAttemptSnapshot> | undefined;
    let lastUsage: LlmResponse["usage"];
    function finish(
      status: ChatRequestAttemptSnapshot["status"],
      response?: LlmResponse
    ) {
      if (!active) return;
      const current = active;
      active = undefined;
      const endedAt = Date.now();
      const ids = [...context.assistantNodeIds()];
      const observed = response?.usage ?? lastUsage;
      const usage =
        observed && !observed.isLocalEstimated
          ? JSON.parse(JSON.stringify(observed))
          : undefined;
      const settled = current.then(
        async (snapshot) =>
          ({
            ...snapshot,
            endedAt,
            status,
            assistantNodeIds: ids,
            processingScope: ids.length > 1 ? ("server" as const) : undefined,
            providerUsage: usage,
            ...(response?.reasoningRemovals && {
              reasoningRemovals: { ...response.reasoningRemovals },
            }),
            ...(response?.reasoningRemovalItems && {
              reasoningRemovalItems: await Promise.all(
                response.reasoningRemovalItems.map(async ({ id, reason }) => ({
                  idHash: await snapshotHash(id),
                  reason,
                }))
              ),
            }),
            providerUsageStatus: usage?.providerUsageStatus ?? "missing",
            reportedUsageFields: usage?.reportedUsageFields,
          }) satisfies ChatRequestAttemptSnapshot
      );
      latest = settled;
      save(settled);
    }
    return {
      observer: {
        onUsage(event) {
          lastUsage = JSON.parse(JSON.stringify(event.usage));
        },
        onRequest(event) {
          if (active) finish("error");
          lastUsage = undefined;
          const attemptId = crypto.randomUUID();
          const attemptIndex = ports.repository.reserve(
            context.sessionId,
            context.requestId,
            context.epoch
          );
          // Snapshot only the body and out-of-band source references. Headers and URL never enter capture.
          const frozen = {
            method: event.request.method,
            url: "",
            headers: {},
            streaming: event.request.streaming,
            body: event.request.body
              ? JSON.parse(JSON.stringify(event.request.body))
              : undefined,
            sourceMap: event.request.sourceMap
              ? JSON.parse(JSON.stringify(event.request.sourceMap))
              : undefined,
          };
          active = Promise.all([
            projectSnapshot(
              frozen,
              route.providerType === "vcp" ||
                (context.isVcpTextChannel === true &&
                  route.actualProfileId === context.logicalProfileId)
            ),
            context.sources,
            context.transformations,
            attemptIndex,
          ]).then(([projection, sources, transformations, attemptIndex]) => ({
            ...projection,
            attemptId,
            attemptIndex,
            requestId: context.requestId,
            sessionId: context.sessionId,
            triggerNodeId: context.triggerNodeId,
            assistantNodeIds: [...context.assistantNodeIds()],
            startedAt: event.startedAt,
            status: "error",
            route: {
              ...route,
              logicalProfileId: context.logicalProfileId,
              logicalModelId: context.logicalModelId,
            },
            sources,
            transformations,
            providerUsageStatus: "missing",
            toolDelivery: context.toolDelivery,
            presetConditionSkips: context.presetConditionSkips?.map((skip) => ({
              ...skip,
              id: limitUtf8(redactSnapshotText(skip.id), 200),
              name:
                typeof skip.name === "string"
                  ? limitUtf8(redactSnapshotText(skip.name), 160)
                  : undefined,
            })),
            presetToolWarnings: context.presetToolWarnings?.map((warning) => ({
              ...warning,
              id: limitUtf8(redactSnapshotText(warning.id), 200),
              name: warning.name
                ? limitUtf8(redactSnapshotText(warning.name), 160)
                : undefined,
              reference: limitUtf8(redactSnapshotText(warning.reference), 256),
            })),
          }));
          // Install a rejection handler immediately; networking may stay pending for a long time.
          void active.catch(() => {});
        },
        onError(event) {
          finish(
            context.signal?.aborted &&
              !isTimeoutError(event.error, context.signal)
              ? "aborted"
              : "error"
          );
        },
      },
      complete(response) {
        finish("completed", response);
      },
      error(error) {
        finish(
          context.signal?.aborted && !isTimeoutError(error, context.signal)
            ? "aborted"
            : "error"
        );
      },
    };
  };
  function supplement(response: LlmResponse) {
    if (!latest || !response.estimatedUsage) return;
    const estimatedUsage = JSON.parse(JSON.stringify(response.estimatedUsage));
    latest = latest.then((snapshot) => ({ ...snapshot, estimatedUsage }));
    save(latest);
  }
  return { capture, supplement, flush: () => Promise.all(pending) };
}
