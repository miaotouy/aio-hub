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

import type { PresetAttachmentRef } from "../types/message";
import type { AgentAsset, ChatAgent } from "../../agents/types";
import { resolvePresetAsset } from "../../agents/asset-refs";
import type { AssetType } from "../../../types/asset-management";
import type { PipelineAttachment } from "../pipeline-attachment";

import type { ContextLogger } from "./ports";

export function createPresetAttachmentResolver({
  logger,
  libraries = [],
}: {
  logger: ContextLogger;
  libraries?: readonly ChatAgent[];
}) {
  /**
   * 将 AgentAsset.type ("image" | "audio" | "video" | "file")
   * 映射为全局 AssetType ("image" | "audio" | "video" | "document" | "text" | "other")
   */
  function mapAgentAssetType(agentType: AgentAsset["type"]): AssetType {
    switch (agentType) {
      case "image":
        return "image";
      case "audio":
        return "audio";
      case "video":
        return "video";
      case "file":
        return "document";
      default:
        return "other";
    }
  }

  /**
   * 根据文件名猜测 MIME 类型
   */
  function guessMimeType(filename: string): string {
    const ext = filename.split(".").pop()?.toLowerCase();
    const mimeMap: Record<string, string> = {
      // 图片
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      webp: "image/webp",
      svg: "image/svg+xml",
      bmp: "image/bmp",
      ico: "image/x-icon",
      // 音频
      mp3: "audio/mpeg",
      wav: "audio/wav",
      ogg: "audio/ogg",
      flac: "audio/flac",
      m4a: "audio/mp4",
      aac: "audio/aac",
      // 视频
      mp4: "video/mp4",
      webm: "video/webm",
      mkv: "video/x-matroska",
      avi: "video/x-msvideo",
      // 文档
      pdf: "application/pdf",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      doc: "application/msword",
      txt: "text/plain",
      md: "text/markdown",
      json: "application/json",
      csv: "text/csv",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    };
    return mimeMap[ext || ""] || "application/octet-stream";
  }

  function resolvePresetAttachments(
    refs: PresetAttachmentRef[] | undefined,
    viewer: ChatAgent
  ): PipelineAttachment[] {
    const results: PipelineAttachment[] = [];

    for (const ref of refs ?? []) {
      const resolved = resolvePresetAsset(ref, viewer, libraries);
      const entryId = resolved?.asset.entryId;
      if (!resolved || !entryId) {
        logger.warn("预设附件已缺失或超出素材库授权范围", {
          assetId: ref.assetId,
          agentId: viewer.id,
          binding: ref.binding,
        });
        continue;
      }

      const { owner, asset } = resolved;
      results.push({
        id: `preset:${owner.id}:${entryId}`,
        type: mapAgentAssetType(asset.type),
        name: asset.filename,
        mimeType: asset.mimeType || guessMimeType(asset.filename),
        size: asset.size,
        source: {
          kind: "agent-private",
          agentId: owner.id,
          entryId,
          relativePath: asset.path,
        },
      });
    }

    return results;
  }
  return resolvePresetAttachments;
}
