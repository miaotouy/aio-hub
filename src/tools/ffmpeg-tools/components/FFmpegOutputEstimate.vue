<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<template>
  <div class="output-estimate" aria-label="输出预估" aria-live="polite">
    <div class="estimate-heading">
      <span>输出预估</span>
      <el-button v-if="busy" link type="danger" size="small" @click="cancel"
        >取消预估</el-button
      >
      <el-button
        v-else-if="canSample && instantSize === undefined"
        link
        type="primary"
        size="small"
        :disabled="disabled"
        @click="sample"
      >
        {{ sampledSize ? "重新预估" : "采样预估" }}
      </el-button>
    </div>
    <div class="estimate-values">
      <strong>{{
        busy
          ? `正在采样 ${progress}`
          : estimatedSize
            ? `约 ${formatSize(estimatedSize)}`
            : "待预估"
      }}</strong>
      <span v-if="dimensions">{{ dimensions }}</span>
      <span
        v-if="comparison"
        :class="{ larger: estimatedSize! > (metadata?.size ?? 0) }"
        >{{ comparison }}</span
      >
    </div>
    <p v-if="error" class="estimate-error">{{ error }}</p>
    <p v-else-if="custom">自定义命令请以实际输出为准。</p>
    <p v-else-if="!canSample">读取有效媒体时长后可预估体积。</p>
    <p v-else-if="busy">使用当前参数编码短片段，请稍候。</p>
    <p v-else-if="audioOnly && sampledSize">
      按音频片段估算，封面大小会影响结果。
    </p>
    <p v-else-if="sampledSize">按短片采样估算，画面变化会影响最终体积。</p>
    <p v-else-if="instantSize !== undefined">
      按时长与码率估算，实际体积会随编码和封装略有浮动。
    </p>
    <p v-else-if="audioOnly">可采样估算音频体积。</p>
    <p v-else>按当前参数采样后可估算输出大小，画质模式的体积会随内容变化。</p>
    <p
      v-if="estimatedSize && metadata?.size && estimatedSize > metadata.size"
      class="larger"
    >
      {{
        audioOnly
          ? "如需减小体积，可选 AAC 或 Opus 并降低音频比特率。"
          : "预计比原文件更大，可降低画质、分辨率，或在专业模式指定码率 / 目标大小。"
      }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { invoke } from "@/platform/native/core";
import { join } from "@/platform/native/path";
import { mkdir, remove } from "@/platform/native/fs";
import { getAppConfigDir } from "@/utils/appPath";
import { createModuleLogger } from "@/utils/logger";
import type { FFmpegExecutionPlan } from "../../../shared/ffmpeg/execution-plan";
import type { MediaMetadata } from "../types";
import {
  buildEstimateSamples,
  estimateFromBitrate,
  estimateFromSamples,
} from "../utils/outputEstimate";

const props = defineProps<{
  plan: FFmpegExecutionPlan;
  metadata: MediaMetadata | null;
  dimensions?: string;
  audioOnly?: boolean;
  custom: boolean;
  disabled: boolean;
}>();
const logger = createModuleLogger("FFmpegOutputEstimate");
const sampledSize = ref<number>();
const busy = ref(false);
const progress = ref("");
const error = ref("");
let currentRun: { cancelled: boolean; taskId?: string } | undefined;
const canSample = computed(
  () =>
    !props.custom &&
    !!props.metadata?.duration &&
    (props.plan.totalDuration ?? 0) > 0
);
const instantSize = computed(() =>
  props.custom || !props.metadata
    ? undefined
    : estimateFromBitrate(props.plan, props.metadata)
);
const estimatedSize = computed(() => sampledSize.value ?? instantSize.value);
const comparison = computed(() => {
  if (!estimatedSize.value || !props.metadata?.size) return "";
  const change = (estimatedSize.value / props.metadata.size - 1) * 100;
  return Math.abs(change) < 1
    ? "与原文件接近"
    : `比原文件${change > 0 ? "增大" : "减小"} ${Math.abs(change).toFixed(0)}%`;
});
const formatSize = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GiB`
    : `${(bytes / 1024 ** 2).toFixed(2)} MiB`;

function cancel() {
  if (!currentRun) return;
  currentRun.cancelled = true;
  if (currentRun.taskId) {
    void invoke("kill_ffmpeg_process", { taskId: currentRun.taskId }).catch(
      (cause) => logger.warn("停止体积采样失败", cause)
    );
  }
}

async function sample() {
  if (busy.value || !canSample.value || props.disabled) return;
  const run = { cancelled: false, taskId: undefined as string | undefined };
  currentRun = run;
  busy.value = true;
  error.value = "";
  const plan = props.plan;
  let directory: string | undefined;
  try {
    directory = await join(
      await getAppConfigDir(),
      "temp",
      "ffmpeg-estimate",
      crypto.randomUUID()
    );
    await mkdir(directory, { recursive: true });
    const extension = plan.outputPath.match(/\.([a-z0-9]+)$/i)?.[1] ?? "mp4";
    const paths = await Promise.all(
      [0, 1, 2].map((index) => join(directory!, `sample-${index}.${extension}`))
    );
    const plans = buildEstimateSamples(plan, paths);
    const results: { size: number; duration: number }[] = [];
    for (const [index, samplePlan] of plans.entries()) {
      if (run.cancelled) return;
      progress.value = `${index + 1}/${plans.length}`;
      run.taskId = `estimate-${crypto.randomUUID()}`;
      await invoke("run_ffmpeg_plan", { taskId: run.taskId, plan: samplePlan });
      run.taskId = undefined;
      if (run.cancelled) return;
      const info = await invoke<MediaMetadata>("get_media_metadata", {
        ffmpegPath: plan.executable,
        inputPath: samplePlan.outputPath,
      });
      if (!info.size || !info.duration)
        throw new Error("采样信息读取失败，请检查 FFmpeg 配置后重试");
      results.push({ size: info.size, duration: info.duration });
    }
    if (!run.cancelled)
      sampledSize.value = estimateFromSamples(results, plan.totalDuration!);
  } catch (cause) {
    if (!run.cancelled) {
      logger.error("输出体积采样失败", cause);
      error.value = "采样失败，请检查当前编码器和 FFmpeg 配置后重试。";
    }
  } finally {
    if (directory) {
      try {
        await remove(directory, { recursive: true });
      } catch (cause) {
        logger.warn("清理体积采样文件失败", cause);
      }
    }
    if (currentRun === run) {
      currentRun = undefined;
      busy.value = false;
    }
  }
}

watch(
  () => JSON.stringify([props.plan, props.metadata, props.custom]),
  () => {
    cancel();
    sampledSize.value = undefined;
    error.value = "";
  },
  { flush: "sync" }
);
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) cancel();
  }
);
onBeforeUnmount(cancel);
</script>

<style scoped>
.output-estimate {
  margin-top: 16px;
  padding: 12px 16px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--card-bg);
}
.estimate-heading,
.estimate-values {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
}
.estimate-heading {
  justify-content: space-between;
  color: var(--text-color-light);
  font-size: 13px;
}
.estimate-values {
  margin-top: 8px;
  font-size: 13px;
  color: var(--text-color);
}
.estimate-values strong {
  font-size: 18px;
}
p {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--text-color-light);
  line-height: 1.5;
}
.larger {
  color: var(--el-color-warning);
}
.estimate-error {
  color: var(--el-color-danger);
}
</style>
