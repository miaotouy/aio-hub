// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { resolveMediaSource } from "@/utils/mediaSource";

/** 读取一帧。纯音频也能由 video 播放，缺少画面时返回 null。 */
export async function generateVideoThumbnail(
  videoUrl: string
): Promise<string | null> {
  const lease = await resolveMediaSource(videoUrl);
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    let finished = false;
    const timeout = setTimeout(
      () => finish(new Error("生成缩略图超时")),
      10000
    );
    function finish(error?: unknown, image: string | null = null) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      video.onloadedmetadata =
        video.onloadeddata =
        video.onseeked =
        video.onerror =
          null;
      video.pause();
      video.removeAttribute("src");
      video.load();
      void lease.release();
      if (error) reject(error);
      else resolve(image);
    }
    function capture() {
      if (finished || video.readyState < 2 || video.seeking) return;
      if (!video.videoWidth || !video.videoHeight) {
        finish();
        return;
      }
      try {
        const scale = Math.min(
          1,
          400 / Math.max(video.videoWidth, video.videoHeight)
        );
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法创建视频缩略图画布");
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish(undefined, canvas.toDataURL("image/jpeg", 0.7));
      } catch (error) {
        finish(error);
      }
    }
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.preload = "auto";
    video.onloadedmetadata = () => {
      video.currentTime = video.duration > 1 ? 1 : video.duration / 2;
    };
    video.onloadeddata = capture;
    video.onseeked = capture;
    video.onerror = () => finish(new Error("无法读取视频缩略图"));
    video.src = lease.url;
  });
}
