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
import { usesClientVideo } from "../../chat/media-input";
import type { Asset } from "../../../types/asset-management";
import { parseModelCombo } from "../../../utils/modelIdUtils";
import type {
  ITranscriptionEngine,
  EngineContext,
  EngineResult,
} from "../../../shared/transcription/types";
import {
  getEffectiveConfig,
  getModelParams,
} from "../../../shared/transcription/config";
import {
  TRANSCRIPTION_TEXT_RESULT,
  detectRepetition,
  detectModelRefusal,
} from "../../../shared/transcription/text";
import type { TranscriptionMediaPorts } from "../ports";
import { buildExecutionPlan } from "../../../shared/ffmpeg/execution-plan";

export class VideoTranscriptionEngineCore implements ITranscriptionEngine {
  constructor(private readonly ports: TranscriptionMediaPorts) {}
  canHandle(asset: Asset): boolean {
    return asset.type === "video";
  }

  async execute(ctx: EngineContext): Promise<EngineResult> {
    const { task } = ctx;
    const config = getEffectiveConfig(ctx);
    const { sendRequest } = this.ports;

    const {
      modelIdentifier,
      prompt,
      temperature,
      maxTokens,
      timeout,
      enableRepetitionDetection,
      enableRefusalDetection,
      refusalKeywords,
    } = getModelParams(ctx, "video");
    const [profileId, modelId] = parseModelCombo(modelIdentifier);

    const clientVideo = usesClientVideo(
      this.ports.getProfileById(profileId),
      modelId
    );
    const { source, hasLocalFile } = clientVideo
      ? {
          source: {
            type: "video_asset" as const,
            assetId: task.assetId,
            mimeType: task.mimeType || "video/mp4",
          },
          hasLocalFile: false,
        }
      : await this.prepareInlineVideo(ctx, profileId);

    const finalPrompt = task.filename
      ? prompt.replace(/\{filename\}/g, task.filename)
      : prompt;

    const response = await sendRequest({
      profileId,
      modelId,
      textResult: TRANSCRIPTION_TEXT_RESULT,

      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: finalPrompt },
            {
              type: "video",
              source,
            },
          ],
        },
      ],
      inspectorContext: {
        toolName: "transcription",
        sessionId: task.assetId,
        purpose: "transcribe-video",
      },
      stream: false,
      temperature,
      maxTokens,
      hasLocalFile,
      timeout: timeout * 1000, // 转换为毫秒
      signal: ctx.signal,
    });

    const cleanedText = response.content;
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

  private async prepareInlineVideo(ctx: EngineContext, profileId: string) {
    const { task } = ctx;
    const config = getEffectiveConfig(ctx);
    // 1. 获取二进制数据 (处理视频压缩逻辑)
    const assetPath = task.path;
    let finalPath = assetPath;

    // 视频特殊处理：检查是否需要压缩，或复用已有的压缩文件
    let reuseTempFile = false;
    if (task.tempFilePath) {
      try {
        const basePath = await this.ports.assets.getAssetBasePath();
        const tempFullPath = `${basePath}/${task.tempFilePath}`.replace(
          /\\/g,
          "/"
        );
        await this.ports.stat(tempFullPath);
        finalPath = task.tempFilePath;
        reuseTempFile = true;
        this.ports.logger.info("复用已有的压缩视频文件", {
          assetId: task.assetId,
          path: finalPath,
        });
      } catch (e) {
        task.tempFilePath = undefined;
      }
    }

    if (!reuseTempFile) {
      const ffmpegPath = this.ports.getFfmpegPath(config.ffmpegPath);
      const maxDirectSizeMB = config.video?.maxDirectSizeMB || 10;

      const basePath = await this.ports.assets.getAssetBasePath();
      const fullPath = `${basePath}/${assetPath}`.replace(/\\/g, "/");

      let shouldCompress = false;
      if (config.video?.enableCompression && ffmpegPath) {
        const isFFmpegAvailable = await this.ports.checkFfmpeg(ffmpegPath);
        if (isFFmpegAvailable) {
          try {
            const fileStat = await this.ports.stat(fullPath);
            const sizeMB = fileStat.size / (1024 * 1024);
            if (sizeMB > maxDirectSizeMB) {
              shouldCompress = true;
              this.ports.logger.info(
                `视频大小 (${sizeMB.toFixed(2)}MB) 超过阈值 (${maxDirectSizeMB}MB)，将尝试压缩`
              );
            }
          } catch (e) {
            this.ports.logger.warn("无法获取视频文件大小，将尝试直接处理", e);
          }
        }
      }

      if (shouldCompress) {
        try {
          const maxFps = config.video?.maxFps || 12;
          const maxResolution = config.video?.maxResolution || 720;
          const enableGpu = config.video?.enableGpu || false;
          const autoAdjustResolution =
            config.video?.autoAdjustResolution ?? true;
          const outputPath = `${fullPath}_compressed.mp4`;

          const metadata = await this.ports
            .probeMedia(ffmpegPath, fullPath)
            .catch(() => ({ duration: undefined, hasAudio: false }));

          const plan = buildExecutionPlan(
            {
              mode: "video",
              inputPath: fullPath,
              outputPath: outputPath,
              ffmpegPath: ffmpegPath,
              hwaccel: enableGpu,
              videoEncoder: enableGpu ? "h264_nvenc" : "libx264",
              qualityMode: "size",
              maxSizeMb: maxDirectSizeMB,
              fps: maxFps,
              scale: autoAdjustResolution
                ? `min(${maxResolution},iw):-2`
                : undefined,
              audioEncoder: metadata.hasAudio ? "aac" : undefined,
            },
            { durationSec: metadata.duration }
          );

          await this.ports.runFfmpegPlan(task, plan);

          finalPath = `${assetPath}_compressed.mp4`;
          task.tempFilePath = finalPath;
          this.ports.logger.info("视频压缩完成，使用压缩文件", { finalPath });
        } catch (e) {
          this.ports.logger.error("视频压缩失败，回退到原始文件", e);
          finalPath = assetPath;
        }
      }
    }

    const basePath = await this.ports.assets.getAssetBasePath();
    const fullPath = `${basePath}/${finalPath}`.replace(/\\/g, "/");
    const networkStrategy = this.ports.getNetworkStrategy(profileId);

    let videoData: string | ArrayBuffer;
    let hasLocalFile = false;

    if (networkStrategy !== "native") {
      // 由传输层在发送时展开文件引用。
      videoData = `local-file://${fullPath}`;
      hasLocalFile = true;
    } else {
      videoData = await this.ports.assets.getAssetBinary(finalPath);
    }

    return {
      source: {
        type: "base64" as const,
        media_type: task.mimeType || "video/mp4",
        data: videoData,
      },
      hasLocalFile,
    };
  }
}
