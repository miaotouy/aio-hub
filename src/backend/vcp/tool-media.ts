// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import {
  applicationDomainPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { exceedsInlineMediaBudget } from "../../shared/chat/request-budget";
import type { JsonValue } from "../../shared/runtime/tools";
import {
  vcpToolMediaExtension,
  vcpToolMediaPath,
} from "../../shared/vcp/tool-media";
import type { LocalMediaReference } from "../../types/local-media";
import { getToolResultContent } from "../../utils/toolResult";
import { assertJson } from "../tools/types";

function asRecord(value: JsonValue | undefined) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : undefined;
}

/** Convert VCP content blocks at the bridge boundary. Only AIO can mint file references. */
export async function storeVcpToolMedia(
  root: string,
  value: JsonValue,
  signal: AbortSignal
): Promise<JsonValue> {
  const record = asRecord(value);
  const { localMedia: _remotePaths, ...result } = record ?? {};
  // Foreign results cannot impersonate the local executor's result envelope.
  if ("result" in result) delete result.executionMetadata;
  const data = asRecord(result.data);
  const nested = getToolResultContent(data);
  const parts = nested ?? getToolResultContent(value);
  if (!parts?.some((part) => part.type === "image_url"))
    return record ? result : value;

  const content: { type: "text"; text: string }[] = [];
  const localMedia: LocalMediaReference[] = [];
  let usedBytes = 0;
  try {
    for (const part of parts) {
      signal.throwIfAborted();
      if (part.type === "text") {
        content.push({ type: "text", text: part.text });
        continue;
      }
      const url = part.image_url.url;
      const header = /^data:((?:image|audio|video)\/[\w.+-]+);base64,/i.exec(
        url
      );
      if (!header && /^https?:\/\//i.test(url)) {
        content.push({ type: "text", text: `VCP 媒体地址：${url}` });
        continue;
      }
      const mimeType = header?.[1].toLowerCase();
      const ext = mimeType && vcpToolMediaExtension(mimeType);
      const base64 = header ? url.slice(header[0].length) : "";
      if (
        !mimeType ||
        !ext ||
        !base64 ||
        base64.length % 4 ||
        /[^A-Za-z0-9+/=]|=[^=]|={3}/.test(base64)
      ) {
        content.push({ type: "text", text: "[VCP 媒体格式无效或暂不支持]" });
        continue;
      }
      if (exceedsInlineMediaBudget(base64.length, usedBytes)) {
        content.push({
          type: "text",
          text: "[VCP 媒体超出大小限制，请减少附件或压缩后重试]",
        });
        continue;
      }

      const id = randomUUID();
      const file = await applicationDomainPath(
        root,
        vcpToolMediaPath({ id, mimeType })!
      );
      signal.throwIfAborted();
      const bytes = Buffer.from(base64, "base64");
      await writeAtomic(file, bytes, 0o600);
      localMedia.push({
        id,
        name: `附件 ${localMedia.length + 1}.${ext}`,
        path: file,
        type: mimeType.split("/")[0] as LocalMediaReference["type"],
        mimeType,
        size: bytes.byteLength,
        vcpToolAttachment: true,
      });
      usedBytes += base64.length;
    }
    signal.throwIfAborted();
  } catch (error) {
    await Promise.allSettled(
      localMedia.map(({ path }) => rm(path, { force: true }))
    );
    signal.throwIfAborted();
    throw Object.assign(
      new Error("无法保存 VCP 工具附件，请检查应用工作目录后重试"),
      { cause: error }
    );
  }

  if (nested && data) {
    const { content: _remoteContent, ...details } = data;
    result.data = details;
  }
  if (!content.some(({ text }) => text.trim()) && localMedia.length)
    content.push({
      type: "text",
      text: `工具返回了 ${localMedia.length} 个媒体附件。`,
    });
  const projected = {
    ...result,
    content,
    ...(localMedia.length ? { localMedia } : {}),
  };
  assertJson(projected);
  return projected;
}
