import { backendSessionsClient } from "@/services/backend-sessions-client";
import { ref } from "vue";
import { hasNativeRuntimeMarker } from "@/platform/core/env";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  RequestSnapshotRepository,
  snapshotBytes,
  SNAPSHOT_LIMITS,
} from "../../../backend/chat/execution/request-snapshot-repository";
import type {
  ChatRequestAttemptSnapshot,
  SnapshotEpoch,
  SessionRequestSnapshotFile,
} from "../../../shared/chat/types/requestSnapshot";

const errorHandler = createModuleErrorHandler("llm-chat/request-snapshots");
export const snapshotStorageError = ref("");
export const snapshotRevision = ref(0);
export {
  snapshotSettings,
  snapshotSettingsState,
  loadSnapshotSettings,
  saveSnapshotSettings,
  reloadSnapshotSettings,
} from "./request-snapshot-settings";
function safeId(id: string) {
  if (!id || id.length > 180 || id.includes("..") || /[\\/:]/.test(id))
    throw new Error("会话标识无效");
  return id;
}
const inNative = hasNativeRuntimeMarker;
const memory = new Map<string, string>();
const browserSnapshots = new RequestSnapshotRepository({
  async read(id) {
    safeId(id);
    const content = memory.get(id);
    if (!content) return null;
    const file = JSON.parse(content) as SessionRequestSnapshotFile;
    if (
      file.schemaVersion !== 1 ||
      file.sessionId !== id ||
      !Array.isArray(file.attempts) ||
      snapshotBytes(file) > SNAPSHOT_LIMITS.sessionBytes
    )
      throw new Error("请求记录损坏，请清空当前会话记录");
    return file;
  },
  async write(file) {
    safeId(file.sessionId);
    memory.set(file.sessionId, JSON.stringify(file));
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
  history: async (id: string) =>
    inNative()
      ? backendSessionsClient.readSnapshotHistory(id)
      : { attempts: await browserSnapshots.list(id), entries: [] },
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
