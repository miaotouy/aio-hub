import { backendSessionsClient } from "@/services/backend-sessions-client";
import { reactive, ref } from "vue";
import { hasNativeRuntimeMarker } from "@/platform/core/env";
import { createConfigManager } from "@/utils/configManager";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  RequestSnapshotRepository,
  snapshotBytes,
  SNAPSHOT_LIMITS,
} from "./requestSnapshotRepository";
import type {
  ChatRequestAttemptSnapshot,
  SnapshotEpoch,
  SessionRequestSnapshotFile,
} from "../types/requestSnapshot";

const logger = createModuleLogger("llm-chat/request-snapshots");
const errorHandler = createModuleErrorHandler("llm-chat/request-snapshots");
export const snapshotStorageError = ref("");
export const snapshotRevision = ref(0);
const manager = createConfigManager({
  moduleName: "llm-chat",
  fileName: "request-snapshot-settings.json",
  version: "1.0.0",
  createDefault: () => ({ enabled: true, saveTextPreview: false }),
});
export const snapshotSettings = reactive({
  enabled: true,
  saveTextPreview: false,
});
let loading: Promise<void> | undefined;
export function loadSnapshotSettings() {
  return (loading ??= manager
    .load()
    .then((settings) => {
      Object.assign(snapshotSettings, settings);
    })
    .catch((error) => {
      snapshotStorageError.value = "读取记录设置失败，请重新打开分析器后重试";
      logger.warn("读取请求记录设置失败", error);
    }));
}
export async function saveSnapshotSettings() {
  await manager.save({
    enabled: snapshotSettings.enabled,
    saveTextPreview: snapshotSettings.saveTextPreview,
  });
}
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
  list: async (id: string) =>
    inNative()
      ? ((await backendSessionsClient.readSnapshots(id))?.attempts ?? [])
      : browserSnapshots.list(id),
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
