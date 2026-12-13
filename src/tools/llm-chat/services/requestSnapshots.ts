import { backendSessionsClient } from "@/services/backend-sessions-client";
import { ref } from "vue";
import { snapshotAttemptSummary } from "../../../shared/chat/contextTrajectory";
import { hasNativeRuntimeMarker } from "@/platform/core/env";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  RequestSnapshotRepository,
  snapshotBytes,
} from "../../../backend/chat/execution/request-snapshot-repository";
import type {
  ChatRequestAttemptSnapshot,
  SnapshotEpoch,
  SessionRequestSnapshotFile,
} from "../../../shared/chat/types/requestSnapshot";

const errorHandler = createModuleErrorHandler("llm-chat/request-snapshots");
export const snapshotStorageError = ref("");
export const snapshotRevision = ref(0);
function safeId(id: string) {
  if (!id || id.length > 180 || id.includes("..") || /[\\/:]/.test(id))
    throw new Error("会话标识无效");
  return id;
}
const inNative = hasNativeRuntimeMarker;
// Browser fallback owns the bounded, immutable snapshots produced by save().
// Keep them addressable without parsing the whole session on every selection.
const memory = new Map<
  string,
  { file: SessionRequestSnapshotFile; detailBytes: number }
>();
const browserSnapshots = new RequestSnapshotRepository({
  async read(id) {
    return memory.get(safeId(id))?.file ?? null;
  },
  async write(file) {
    const detailBytes = file.attempts.reduce(
      (sum, attempt) => sum + snapshotBytes(attempt),
      0
    );
    memory.set(safeId(file.sessionId), { file, detailBytes });
    snapshotStorageError.value = "";
    snapshotRevision.value++;
  },
});
function backendEpoch(epoch: SnapshotEpoch): string {
  if (typeof epoch !== "string")
    throw new Error("请求记录代次无效，请重新发起请求");
  return epoch;
}
async function changed(operation: Promise<unknown>) {
  await operation;
  snapshotStorageError.value = "";
  snapshotRevision.value++;
}
export const requestSnapshots = {
  history: async (id: string) => {
    if (inNative()) return backendSessionsClient.readSnapshotHistory(id);
    const attempts = await browserSnapshots.list(id);
    return {
      attempts: structuredClone(attempts.map(snapshotAttemptSummary)),
      entries: [],
      detailBytes: memory.get(id)?.detailBytes ?? 0,
    };
  },
  detail: async (id: string, attemptId: string) => {
    if (inNative())
      return backendSessionsClient.readSnapshotAttempt(id, attemptId);
    const attempts = await browserSnapshots.list(id);
    return structuredClone(
      attempts.find((item) => item.attemptId === attemptId) ?? null
    );
  },
  prepare: (id: string): Promise<SnapshotEpoch> =>
    inNative()
      ? backendSessionsClient.prepareSnapshotCapture(id)
      : browserSnapshots.prepare(id),
  reserve: (id: string, requestId: string, epoch: SnapshotEpoch) =>
    inNative()
      ? backendSessionsClient.reserveSnapshotAttempt(
          id,
          requestId,
          backendEpoch(epoch)
        )
      : browserSnapshots.reserve(id, requestId),
  save: (attempt: ChatRequestAttemptSnapshot, epoch: SnapshotEpoch) =>
    inNative()
      ? changed(
          backendSessionsClient.saveSnapshotAttempt(
            attempt,
            backendEpoch(epoch)
          )
        )
      : browserSnapshots.save(attempt, epoch),
  clear: (id: string) =>
    inNative()
      ? changed(backendSessionsClient.clearSnapshots(id))
      : browserSnapshots.clear(id),
  invalidateDeleted(id: string) {
    if (!inNative()) browserSnapshots.invalidateDeleted(id);
  },
  invalidateRestored(id: string) {
    if (!inNative()) browserSnapshots.invalidateRestored(id);
  },
};
export function reportSnapshotError(error: unknown) {
  snapshotStorageError.value =
    "请求记录保存失败，可在分析器中刷新或清空记录后重试";
  errorHandler.handle(error as Error, {
    userMessage: snapshotStorageError.value,
    showToUser: false,
  });
}
