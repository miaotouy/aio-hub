// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { listen } from "@/platform/native/events";
import { getCurrentWindow } from "@/platform/native/window";
import {
  supportsVisualPreview,
  visualPreviewHost as host,
} from "@/platform/modules/visual-preview";
import {
  PREVIEW_TIMEOUT_MS,
  type VisualPreviewJob,
  type VisualPreviewQueue,
  type VisualPreviewResult,
} from "@/shared/runtime/visual-preview";
import { createModuleLogger } from "@/utils/logger";
import { backgroundJsRuntimeBridge as backend } from "./background-js-runtime-bridge";

const logger = createModuleLogger("VisualPreview");

// The browser reports CSS pixels. A WebView2 capture can contain several device pixels per CSS pixel.
async function crop(dataUrl: string, job: VisualPreviewJob, cssHeight: number) {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const width = image.naturalWidth;
  const height = Math.min(
    image.naturalHeight,
    Math.ceil((cssHeight * image.naturalHeight) / job.height)
  );
  const scale = Math.min(1, job.maxDimension / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("图片处理失败，请缩小预览尺寸后重试");
  context.imageSmoothingQuality = "high";
  context.drawImage(
    image,
    0,
    0,
    width,
    height,
    0,
    0,
    canvas.width,
    canvas.height
  );
  return canvas.toDataURL("image/png").split(",")[1];
}

export async function captureVisualJob(
  job: VisualPreviewJob,
  signal: AbortSignal
): Promise<VisualPreviewResult> {
  signal.throwIfAborted();
  const { id } = job;
  const channel = new BroadcastChannel(`visual-preview:${id}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: () => void;
  try {
    const frameReady = new Promise<{ height: number; warnings: string[] }>(
      (resolve, reject) => {
        let paintHeight = 0;
        let started = false;
        cancel = () => {
          reject(signal.reason);
          void host
            .closeVisualPreview(id)
            .catch((error) => logger.warn("取消预览失败", error));
        };
        signal.addEventListener("abort", cancel, { once: true });
        timer = setTimeout(() => {
          if (paintHeight > 0)
            resolve({
              height: paintHeight,
              warnings: ["首屏等待超时，部分资源可能仍在加载"],
            });
          else
            reject(
              new Error("未收到本次作品的首屏，请检查入口或缩小作品后重试")
            );
        }, PREVIEW_TIMEOUT_MS);
        channel.onmessage = ({ data }) => {
          if (data?.type === "connected" && !started) {
            started = true;
            channel.postMessage(job);
          } else if (data?.type === "failed") reject(new Error(data.error));
          else if (data?.type === "paintable") paintHeight = data.height;
          else if (data?.type === "ready") resolve(data);
        };
      }
    );
    const [frame] = await Promise.all([
      frameReady,
      host.openVisualPreview(id, job.width, job.height),
    ]);
    signal.throwIfAborted();
    if (!Number.isFinite(frame.height) || frame.height <= 0)
      throw new Error("作品没有可截图的区域，请检查内容后重试");
    const image = await crop(
      await host.captureVisualPreview(id),
      job,
      frame.height
    );
    if (frame.height > job.height)
      frame.warnings.push(`作品较长，仅截取顶部 ${job.height} px`);
    signal.throwIfAborted();
    return { id, image, warnings: frame.warnings };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel!);
    channel.close();
    await host
      .closeVisualPreview(id)
      .catch((error) => logger.warn("释放预览视口失败", error));
  }
}

export async function startVisualPreviewHost() {
  if (!supportsVisualPreview() || getCurrentWindow().label !== "main") return;
  const active = new Map<string, AbortController>();
  async function render(job: VisualPreviewJob) {
    const controller = new AbortController();
    active.set(job.id, controller);
    try {
      const result = await captureVisualJob(job, controller.signal).catch(
        (error): VisualPreviewResult => ({
          id: job.id,
          error: error instanceof Error ? error.message : String(error),
        })
      );
      if (!controller.signal.aborted)
        await backend.call("tools.finishVisualPreview", result);
    } finally {
      active.delete(job.id);
    }
  }
  async function synchronize() {
    const queue = await backend.call<VisualPreviewQueue>(
      "tools.claimVisualPreview",
      null
    );
    for (const [id, controller] of active)
      if (!queue.active.includes(id)) controller.abort();
    for (const job of queue.jobs)
      void render(job).catch((error) => logger.warn("回传视觉预览失败", error));
  }
  // Serialize invalidations so an earlier response cannot cancel a newer job.
  let pending = Promise.resolve();
  const refresh = () => {
    pending = pending
      .then(synchronize)
      .catch((error) => logger.warn("读取视觉预览任务失败", error));
  };
  const stop = await listen("visual-preview://changed", refresh);
  window.addEventListener(
    "pagehide",
    () => {
      stop();
      for (const controller of active.values()) controller.abort();
    },
    { once: true }
  );
  refresh();
}
