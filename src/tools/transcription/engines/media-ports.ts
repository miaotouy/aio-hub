// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { useFFmpeg } from "@/composables/useFFmpeg";
import { computed } from "vue";
import { invoke } from "@/platform/native/core";
import { listen } from "@/platform/native/events";
import { stat } from "@/platform/native/fs";
import { getHostCapability } from "@/platform/core/capabilities";
import type { TranscriptionMediaPorts } from "../../../backend/transcription/ports";
/** Existing renderer media effects; the shared engine owns all conversion and request decisions. */
export const rendererMediaPorts: Pick<
  TranscriptionMediaPorts,
  | "getFfmpegPath"
  | "stat"
  | "checkFfmpeg"
  | "probeMedia"
  | "runFfmpegPlan"
  | "supportsFileUpload"
> = {
  getFfmpegPath: (configPath) =>
    useFFmpeg(computed(() => configPath)).activeFfmpegPath.value,
  stat,
  checkFfmpeg: (path) => invoke("check_ffmpeg_availability", { path }),
  probeMedia: (ffmpegPath, inputPath) =>
    invoke("get_media_metadata", { ffmpegPath, inputPath }),
  async runFfmpegPlan(task, plan) {
    const unlisten = await listen<{
      taskId: string;
      progress: { percent: number };
    }>("ffmpeg-progress", (event) => {
      if (event.payload.taskId === task.id)
        task.progress = event.payload.progress.percent;
    });
    try {
      await invoke("run_ffmpeg_plan", { taskId: task.id, plan });
    } finally {
      unlisten();
    }
  },
  supportsFileUpload: () => getHostCapability("backgroundJsRuntime").available,
};
