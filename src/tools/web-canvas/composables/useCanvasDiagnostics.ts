// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref } from "vue";
import { backendCanvasRuntimeClient } from "@/services/backend-canvas-runtime-client";
import type { CanvasPreviewMessage } from "../components/window/CanvasPreviewPane.vue";
import { createModuleLogger } from "@/utils/logger";

const logger = createModuleLogger("Canvas/Diagnostics");
export function useCanvasDiagnostics() {
  const owner = crypto.randomUUID();
  const error = ref("");
  const pending = new Set<Promise<void>>();
  let sequence = 0,
    current = "";
  async function beginPreview(
    canvasId: string,
    revision: string,
    generation: number
  ) {
    const sessionId = crypto.randomUUID();
    current = sessionId;
    error.value = "";
    return (
      await backendCanvasRuntimeClient.begin(
        canvasId,
        revision,
        owner,
        generation,
        sessionId
      )
    ).id;
  }
  function report(payload: CanvasPreviewMessage) {
    if (
      payload.type !== "canvas-runtime-error" ||
      payload.sessionId !== current
    )
      return;
    if (pending.size >= 20) {
      error.value = "预览错误较多，部分记录已跳过，请修复后刷新";
      return;
    }
    const task: Promise<void> = backendCanvasRuntimeClient
      .report(payload.sessionId, String(++sequence), {
        level:
          payload.level === "warn" || payload.level === "info"
            ? payload.level
            : "error",
        message: payload.message || "预览运行错误",
        filename: payload.filename,
        lineno: payload.lineno,
        colno: payload.colno,
        stack: payload.stack,
      })
      .then(() => {})
      .catch((failure) => {
        if (current !== payload.sessionId) return;
        if (!error.value) logger.warn("保存预览错误失败", failure);
        error.value = "预览错误保存失败，请刷新预览后重试";
      })
      .finally(() => pending.delete(task));
    pending.add(task);
  }
  return {
    beginPreview,
    report,
    error,
    flush: () => Promise.all(pending),
  };
}
