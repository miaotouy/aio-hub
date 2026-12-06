// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";
import { TRANSCRIPTION_TEXT_RESULT } from "../../shared/transcription/text";
import type { OcrEngineConfig } from "../../shared/ocr/types";
import type { ImageTranscriptionPorts } from "../transcription/ports";
export function createVlmOcrRecognizer<Image>(
  ports: Pick<
    ImageTranscriptionPorts<Image>,
    | "sendRequest"
    | "getProfileById"
    | "getImageDimensions"
    | "resizeImage"
    | "logger"
  > & { getImageBinary(image: Image): Promise<ArrayBuffer> }
) {
  return async (
    image: Image,
    config: Extract<OcrEngineConfig, { type: "vlm" }>,
    signal?: AbortSignal
  ): Promise<string> => {
    const {
      sendRequest,
      getProfileById,
      getImageDimensions,
      resizeImage,
      logger,
    } = ports;
    signal?.throwIfAborted();

    // 获取模型安全约束
    const profile = getProfileById(config.profileId);
    const model = profile?.models.find((m) => m.id === config.modelId);
    const maxDim = model?.capabilities?.maxImageDimension;

    let imageBuffer = await ports.getImageBinary(image);

    // 模型安全约束缩放
    if (maxDim && maxDim > 0) {
      try {
        const dims = await getImageDimensions(imageBuffer);
        if (dims.width > maxDim || dims.height > maxDim) {
          imageBuffer = await resizeImage(imageBuffer, {
            maxWidth: maxDim,
            maxHeight: maxDim,
          });
          logger.debug("模型安全约束：图片已自动缩放", {
            original: `${dims.width}×${dims.height}`,
            maxDim,
          });
        }
      } catch (e) {
        logger.warn("模型安全约束缩放失败，保持原始图片", { error: e });
      }
    }

    signal?.throwIfAborted();
    const imageBase64 = btoa(
      new Uint8Array(imageBuffer).reduce(
        (data, byte) => data + String.fromCharCode(byte),
        ""
      )
    );

    // 调用通用 LLM 请求中间件
    const response = await sendRequest({
      profileId: config.profileId,
      modelId: config.modelId,
      textResult: TRANSCRIPTION_TEXT_RESULT,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text:
                config.prompt ||
                "请识别图片中的所有文字内容，保持原有格式和换行。直接输出文字内容，不要添加任何解释或说明。",
            },
            {
              type: "image",
              imageBase64,
            },
          ],
        },
      ],
      inspectorContext: {
        toolName: "smart-ocr",
        purpose: "ocr",
      },
      signal,
      maxTokens: config.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      temperature: config.temperature ?? 0,
    });

    return response.content.trim();
  };
}
