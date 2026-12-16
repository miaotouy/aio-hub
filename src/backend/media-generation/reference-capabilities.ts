// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isOpenRouterProfile } from "@aiohub/llm-core";
import type { LlmProfile } from "../../types/llm-profiles";

// 与媒体工作台的单次输入上限一致；遮罩单独传输。
export const maxReferenceImages = 16;

function modelLimit(modelId: string) {
  const id = modelId.toLowerCase().split("/").pop();
  switch (id) {
    case "dall-e-3":
      return 0;
    case "dall-e-2":
    case "qwen-image-edit":
    case "kolors":
      return 1;
    case "gemini-3-pro-image-preview":
    case "gemini-3-pro-image":
    case "gemini-3.1-flash-image-preview":
    case "gemini-3.1-flash-image":
    case "gemini-nano-banana-2.1":
      return 14;
    default:
      return maxReferenceImages;
  }
}

/** 调度层传入已路由的 effectiveProfile，channelType 保留聚合渠道身份。 */
export function imageReferenceCapabilities(
  profile: LlmProfile,
  modelId: string
) {
  const limit = modelLimit(modelId);
  const model = profile.models.find((item) => item.id === modelId);
  // 对话、Responses 和 Gemini 均逐张发送图片，不走 Images Edits。
  if (
    model?.capabilities?.preferChat ||
    profile.type === "openai-responses" ||
    profile.type === "gemini"
  )
    return { limit, supportsMask: false };
  // executeOpenAiImage 优先转发到 SiliconFlow 的 image / image2 / image3。
  if (profile.type === "siliconflow" || profile.channelType === "siliconflow")
    return { limit: Math.min(limit, 3), supportsMask: false };
  return {
    limit,
    supportsMask:
      !isOpenRouterProfile(profile) &&
      !modelId.toLowerCase().includes("agnes-image-"),
  };
}
