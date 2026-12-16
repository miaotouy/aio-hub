// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { LlmMessageContent } from "@/llm-apis/types";
import { inferImageMimeType } from "@/llm-apis/request-builder";
import type { ProcessableMessage } from "@/shared/chat/context";

type MediaPart = Extract<
  LlmMessageContent,
  { type: "image" | "audio" | "video" | "document" }
>;
type MediaData = string | ArrayBuffer | Uint8Array;

export interface RequestMediaPreview {
  index: number;
  type: MediaPart["type"];
  title: string;
  mimeType: string;
  size?: number;
  url: string;
  data?: MediaData;
}

export function decodePreviewMedia(data: MediaData): Uint8Array {
  if (typeof data !== "string")
    return data instanceof Uint8Array ? data : new Uint8Array(data);
  const base64 = data.startsWith("data:")
    ? data.slice(data.indexOf(",") + 1)
    : data;
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

function mediaUrl(data: MediaData, mimeType: string): string {
  if (typeof data === "string") {
    if (/^(data:|https?:\/\/)/i.test(data)) return data;
    return `data:${mimeType};base64,${data}`;
  }
  const bytes = decodePreviewMedia(data);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mimeType};base64,${btoa(binary)}`;
}

function mediaSize(data: MediaData): number | undefined {
  if (typeof data !== "string") return data.byteLength;
  if (/^https?:\/\//i.test(data)) return undefined;
  const offset = data.startsWith("data:") ? data.indexOf(",") + 1 : 0;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor(((data.length - offset) * 3) / 4) - padding);
}

/** Read the completed message, preserving the actual media order and bytes. */
export function requestMediaPreviews(
  content: string | LlmMessageContent[],
  sources: ProcessableMessage["_attachmentPreviews"] = []
): RequestMediaPreview[] {
  if (!Array.isArray(content)) return [];
  const owners = new Map(
    sources.flatMap((source) =>
      source.contentIndices.map(
        (index, position) =>
          [
            index,
            {
              name: source.name,
              position,
              count: source.contentIndices.length,
            },
          ] as const
      )
    )
  );
  return content.flatMap((part, index): RequestMediaPreview[] => {
    if (
      part.type !== "image" &&
      part.type !== "audio" &&
      part.type !== "video" &&
      part.type !== "document"
    )
      return [];
    const owner = owners.get(index);
    const label = {
      image: "图片",
      audio: "音频",
      video: "视频",
      document: "文档",
    }[part.type];
    const title = owner
      ? `${owner.name}${owner.count > 1 ? ` · ${owner.position + 1}/${owner.count}` : ""}`
      : `${label} ${index + 1}`;
    let data: MediaData;
    let mimeType: string;
    if (part.type === "image") {
      data = part.imageBase64;
      mimeType =
        typeof data === "string" && data.startsWith("data:")
          ? data.slice(5, data.indexOf(";"))
          : inferImageMimeType(data);
    } else {
      const source = part.source;
      if (source.type === "video_asset")
        return [
          { index, type: "video", title, mimeType: source.mimeType, url: "" },
        ];
      if (source.type === "file_uri")
        return [
          {
            index,
            type: part.type,
            title,
            mimeType: source.mime_type,
            url: source.file_uri,
          },
        ];
      data = source.data;
      mimeType = source.media_type;
    }
    return [
      {
        index,
        type: part.type,
        title,
        mimeType,
        size: mediaSize(data),
        url: mediaUrl(data, mimeType),
        data,
      },
    ];
  });
}
