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
import type { TranscriptionAudioSource } from "@/llm-apis/transcription-types";
import { buildExecutionPlan } from "@/tools/ffmpeg-tools/utils/executionPlan";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useLlmRequest } from "@/composables/useLlmRequest";
import type { LlmMessageContent } from "@/llm-apis/common";
import { parseModelCombo } from "@/utils/modelIdUtils";
import type { Asset } from "@/types/asset-management";
import { useFFmpeg } from "@/composables/useFFmpeg";
import { createModuleLogger } from "@/utils/logger";
import { listen } from "@/platform/native/events";
import { invoke } from "@/platform/native/core";
import { stat } from "@/platform/native/fs";
import { computed } from "vue";
import { getHostCapability } from "@/platform/core/capabilities";

import {
  cleanLlmOutput,
  detectRepetition,
  detectModelRefusal,
} from "../utils/text";
import type {
  ITranscriptionEngine,
  EngineContext,
  EngineResult,
} from "../types";
import { getModelParams, getEffectiveConfig } from "./base";

const logger = createModuleLogger("transcription/engines/audio");

// 文件大小阈值：超过此值使用 Rust 代理，避免 IPC 阻塞（10MB）
const FILE_SIZE_THRESHOLD = 10 * 1024 * 1024;

export class AudioTranscriptionEngine implements ITranscriptionEngine {
  canHandle(asset: Asset): boolean {
    return asset.type === "audio";
  }

  async execute(ctx: EngineContext): Promise<EngineResult> {
    const { task } = ctx;
    const config = getEffectiveConfig(ctx);
    const { sendRequest, getNetworkStrategy } = useLlmRequest();
    const { getProfileById } = useLlmProfiles();

    const {
      modelIdentifier,
      prompt,
      temperature,
      maxTokens,
      timeout,
      enableRepetitionDetection,
      enableRefusalDetection,
      refusalKeywords,
    } = getModelParams(ctx, "audio");
    const [profileId, modelId] = parseModelCombo(modelIdentifier);

    // 模型具备 asr 能力时，走专用 /v1/audio/transcriptions (Whisper 风格) 端点，
    // 而不是把音频塞进多模态 chat 请求 (如 audio.cpp ASR 模型)。
    const profile = getProfileById(profileId);
    const model = profile?.models.find((m) => m.id === modelId);
    const useSttApi = model?.capabilities?.asr === true;

    // 1. 获取资产对象以检查文件大小并处理压缩逻辑
    const assetPath = task.path;
    let finalPath = assetPath;

    // 音频特殊处理：检查是否需要压缩/转换，或复用已有的处理文件
    let reuseTempFile = false;
    if (task.tempFilePath) {
      try {
        const basePath = await assetManagerEngine.getAssetBasePath();
        const tempFullPath = `${basePath}/${task.tempFilePath}`.replace(
          /\\/g,
          "/"
        );
        await stat(tempFullPath);
        // STT 专用端点只接受 WAV；m4a 压缩产物只能用于多模态 chat 路径
        if (!useSttApi || task.tempFilePath.toLowerCase().endsWith(".wav")) {
          finalPath = task.tempFilePath;
          reuseTempFile = true;
          logger.info("复用已有的压缩音频文件", {
            assetId: task.assetId,
            path: finalPath,
          });
        }
      } catch (e) {
        task.tempFilePath = undefined;
      }
    }

    if (!reuseTempFile) {
      const { activeFfmpegPath } = useFFmpeg(computed(() => config.ffmpegPath));
      const ffmpegPath = activeFfmpegPath.value;

      const basePath = await assetManagerEngine.getAssetBasePath();
      const fullPath = `${basePath}/${assetPath}`.replace(/\\/g, "/");
      const isWavInput = assetPath.toLowerCase().endsWith(".wav");

      if (useSttApi) {
        // STT 专用端点需要 WAV 输入（audio.cpp 仅支持 WAV 上传，MP3 尚未支持）
        if (!isWavInput) {
          if (!ffmpegPath) {
            throw new Error(
              "语音转写 (STT) 需要 WAV 音频输入，请先在设置中配置 ffmpeg 路径以自动转换"
            );
          }
          const isFFmpegAvailable = await invoke<boolean>(
            "check_ffmpeg_availability",
            { path: ffmpegPath }
          );
          if (!isFFmpegAvailable) {
            throw new Error(
              "语音转写 (STT) 需要 WAV 音频输入，且未检测到可用的 ffmpeg"
            );
          }
          const outputPath = `${fullPath}_stt.wav`;

          const unlisten = await listen<{
            taskId: string;
            progress: { percent: number };
          }>("ffmpeg-progress", (event) => {
            if (event.payload.taskId === task.id) {
              task.progress = event.payload.progress.percent;
            }
          });

          try {
            const plan = buildExecutionPlan({
              mode: "extract_audio",
              inputPath: fullPath,
              outputPath: outputPath,
              ffmpegPath: ffmpegPath,
              hwaccel: false,
              audioEncoder: "pcm_s16le",
            });
            await invoke("run_ffmpeg_plan", {
              taskId: task.id,
              plan,
            });
          } finally {
            unlisten();
          }

          finalPath = `${assetPath}_stt.wav`;
          task.tempFilePath = finalPath;
          logger.info("音频已转换为 WAV 供 STT 端点使用", {
            path: finalPath,
          });
        }
      } else if (config.audio?.enableCompression && ffmpegPath) {
        const maxDirectSizeMB = config.audio?.maxDirectSizeMB || 10;

        let shouldCompress = false;
        const isFFmpegAvailable = await invoke<boolean>(
          "check_ffmpeg_availability",
          { path: ffmpegPath }
        );
        if (isFFmpegAvailable) {
          try {
            const fileStat = await stat(fullPath);
            const sizeMB = fileStat.size / (1024 * 1024);
            if (sizeMB > maxDirectSizeMB) {
              shouldCompress = true;
              logger.info(
                `音频大小 (${sizeMB.toFixed(2)}MB) 超过阈值 (${maxDirectSizeMB}MB)，将尝试压缩`
              );
            }
          } catch (e) {
            logger.warn("无法获取音频文件大小，将尝试直接处理", e);
          }
        }

        if (shouldCompress) {
          try {
            const bitrate = config.audio?.bitrate || "128k";
            const outputPath = `${fullPath}_compressed.m4a`;

            // 监听进度
            const unlisten = await listen<{
              taskId: string;
              progress: { percent: number };
            }>("ffmpeg-progress", (event) => {
              if (event.payload.taskId === task.id) {
                task.progress = event.payload.progress.percent;
              }
            });

            try {
              const plan = buildExecutionPlan({
                mode: "extract_audio",
                inputPath: fullPath,
                outputPath: outputPath,
                ffmpegPath: ffmpegPath,
                hwaccel: false,
                audioEncoder: "aac",
                audioBitrate: bitrate,
              });
              await invoke("run_ffmpeg_plan", {
                taskId: task.id,
                plan,
              });
            } finally {
              unlisten();
            }

            finalPath = `${assetPath}_compressed.m4a`;
            task.tempFilePath = finalPath;
            logger.info("音频压缩完成，使用压缩文件", { finalPath });
          } catch (e) {
            logger.error("音频压缩失败，回退到原始文件", e);
            finalPath = assetPath;
          }
        }
      }
    }

    // 2. 发送请求
    // 让出主线程执行权
    await new Promise((resolve) => setTimeout(resolve, 50));

    const basePath = await assetManagerEngine.getAssetBasePath();
    const fullFullPath = `${basePath}/${finalPath}`.replace(/\\/g, "/");

    const finalPrompt = task.filename
      ? prompt.replace(/\{filename\}/g, task.filename)
      : prompt;

    const isWavFinal = finalPath.toLowerCase().endsWith(".wav");

    // 专用 STT 端点路径：Whisper 风格 /v1/audio/transcriptions multipart 上传
    if (useSttApi) {
      const sttMime = isWavFinal ? "audio/wav" : task.mimeType || "audio/mpeg";
      const sttFilename = isWavFinal
        ? task.filename?.toLowerCase().endsWith(".wav")
          ? task.filename
          : "audio.wav"
        : "audio.wav";

      let audio: TranscriptionAudioSource;
      try {
        const finalStat = await stat(fullFullPath);
        const networkStrategy = getNetworkStrategy(profileId);
        if (
          getHostCapability("backgroundJsRuntime").available ||
          (networkStrategy !== "native" && finalStat.size > FILE_SIZE_THRESHOLD)
        ) {
          audio = {
            kind: "local-file",
            path: fullFullPath,
            mediaType: sttMime,
            filename: sttFilename,
          };
        } else {
          audio = {
            kind: "base64",
            data: await assetManagerEngine.getAssetBase64(finalPath),
            mediaType: sttMime,
            filename: sttFilename,
          };
        }
      } catch (e) {
        // 回退逻辑
        audio = {
          kind: "base64",
          data: await assetManagerEngine.getAssetBase64(finalPath),
          mediaType: sttMime,
          filename: sttFilename,
        };
      }

      const response = await sendRequest({
        profileId,
        modelId,
        transcriptionInput: {
          audio,
          prompt: finalPrompt,
        },
        inspectorContext: {
          toolName: "transcription",
          sessionId: task.assetId,
          purpose: "transcribe-audio-stt",
        },
        hasLocalFile: audio.kind === "local-file",
        timeout: timeout * 1000,
        signal: ctx.signal,
      });

      const cleanedText = cleanLlmOutput(response.content);
      const repetition = detectRepetition(cleanedText, config.repetitionConfig);

      if (enableRepetitionDetection && repetition.isRepetitive) {
        throw new Error(`检测到模型回复存在严重复读: ${repetition.reason}`);
      }

      const sttRefusal = detectModelRefusal(cleanedText, {
        enabled: enableRefusalDetection,
        refusalKeywords,
      });

      return {
        text: cleanedText,
        isEmpty: !cleanedText || cleanedText.trim().length === 0,
        warning: sttRefusal.isRefusal ? sttRefusal.reason : undefined,
      };
    }

    let audioData: string;
    let hasLocalFile = false;

    // 检查处理后的文件大小
    try {
      const finalStat = await stat(fullFullPath);
      const networkStrategy = getNetworkStrategy(profileId);

      if (
        networkStrategy !== "native" &&
        finalStat.size > FILE_SIZE_THRESHOLD
      ) {
        audioData = `local-file://${fullFullPath}`;
        hasLocalFile = true;
      } else {
        audioData = await assetManagerEngine.getAssetBase64(finalPath);
      }
    } catch (e) {
      // 回退逻辑
      audioData = await assetManagerEngine.getAssetBase64(finalPath);
    }

    const content: LlmMessageContent[] = [
      { type: "text", text: finalPrompt },
      {
        type: "audio",
        source: {
          type: "base64",
          media_type: task.mimeType || "audio/mpeg",
          data: audioData,
        },
      },
    ];

    const response = await sendRequest({
      profileId,
      modelId,
      messages: [{ role: "user", content }],
      inspectorContext: {
        toolName: "transcription",
        sessionId: task.assetId,
        purpose: "transcribe-audio",
      },
      stream: false,
      temperature,
      maxTokens,
      hasLocalFile: hasLocalFile,
      timeout: timeout * 1000,
      signal: ctx.signal,
    });

    const cleanedText = cleanLlmOutput(response.content);
    const repetition = detectRepetition(cleanedText, config.repetitionConfig);

    if (enableRepetitionDetection && repetition.isRepetitive) {
      throw new Error(`检测到模型回复存在严重复读: ${repetition.reason}`);
    }

    const refusal = detectModelRefusal(cleanedText, {
      enabled: enableRefusalDetection,
      refusalKeywords,
    });

    return {
      text: cleanedText,
      isEmpty: !cleanedText || cleanedText.trim().length === 0,
      warning: refusal.isRefusal ? refusal.reason : undefined,
    };
  }
}
