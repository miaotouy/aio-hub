// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { exceedsInlineMediaBudget } from "../../shared/chat/request-budget";
import type { JsonValue, ToolArguments } from "../../shared/runtime/tools";
import { vcpToolMediaExtension } from "../../shared/vcp/tool-media";
import type { Asset } from "../../types/asset-management";
import type { LocalMediaReference } from "../../types/local-media";
import {
  getToolResultContent,
  stringifyToolResult,
} from "../../utils/toolResult";
import { assertJson } from "../tools/types";
import {
  inspectVcpToolMedia,
  localVcpConnection,
  vcpOutputUrl,
  vcpReadArgument,
} from "./local-tool-media";

export type ImportVcpToolAsset = (
  bytes: Uint8Array,
  originalName: string,
  plugin: string,
  signal: AbortSignal
) => Promise<{ asset: Asset; path: string }>;

type Invocation = { plugin: string; command: string; args: ToolArguments };
type MediaPorts = {
  connection?: Awaited<ReturnType<typeof localVcpConnection>>;
  loadPolicy: Parameters<typeof inspectVcpToolMedia>[2];
  importAsset?: ImportVcpToolAsset;
};
type LocalCandidate = NonNullable<
  Awaited<ReturnType<typeof inspectVcpToolMedia>>
>;
type TextPart = { type: "text"; text: string };

function asRecord(value: JsonValue | undefined) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : undefined;
}

function strings(value: JsonValue | undefined) {
  return typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
}

function mediaCandidates(
  records: ReturnType<typeof asRecord>[],
  text: string[]
) {
  const paths = records.flatMap((record) => strings(record?.serverPath));
  const urls = records.flatMap((record) =>
    [
      "imageUrl",
      "imageUrls",
      "fileUrl",
      "fileUrls",
      "audioUrl",
      "videoUrl",
      "mediaUrl",
    ].flatMap((key) => strings(record?.[key]))
  );
  for (const line of text)
    for (const [url] of line.matchAll(/https?:\/\/[^\s<>"'`]+/gi))
      urls.push(url.replace(/[\])]+$/, ""));
  return { paths, urls };
}

async function mediaHash(candidate: LocalCandidate, signal: AbortSignal) {
  try {
    const hash = createHash("sha256");
    // Read only candidates of the same size as an inline part, and detect growth during the comparison.
    for await (const chunk of createReadStream(candidate.path, {
      end: candidate.size,
      signal,
    }))
      hash.update(chunk);
    return hash.digest("hex");
  } catch {
    signal.throwIfAborted();
    return;
  }
}

function projectedLocal(candidate: LocalCandidate): LocalMediaReference {
  return { id: randomUUID(), ...candidate, vcpToolAttachment: true };
}

/** Convert media at the bridge boundary so only AIO can issue attachment references. */
export async function storeVcpToolMedia(
  value: JsonValue,
  invocation: Invocation,
  ports: MediaPorts,
  signal: AbortSignal
): Promise<JsonValue> {
  const record = asRecord(value);
  const { localMedia: _remotePaths, ...result } = record ?? {};
  if ("result" in result) delete result.executionMetadata;
  const data = asRecord(result.data);
  const nested = getToolResultContent(data);
  const parts = nested ?? getToolResultContent(value) ?? [];
  const mediaParts = parts.filter((part) => part.type === "image_url");
  const text = parts
    .filter((part) => part.type === "text")
    .map((part) => part.text);
  if (typeof value === "string") text.push(value);

  const outputs = new Map<string, LocalCandidate>();
  let input: LocalCandidate | undefined;
  const { connection, loadPolicy, importAsset } = ports;
  if (connection) {
    const { paths, urls } = mediaCandidates(
      [asRecord(result.details), asRecord(data?.details), result, data],
      [...text, ...strings(result.result)]
    );
    for (const url of [
      ...urls,
      ...mediaParts.map((part) => part.image_url.url),
    ]) {
      const output = vcpOutputUrl(connection, url);
      if (output) paths.push(output);
    }
    for (const candidate of new Set(paths)) {
      signal.throwIfAborted();
      const media = await inspectVcpToolMedia(
        connection,
        candidate,
        loadPolicy,
        true
      );
      if (media && !outputs.has(media.path)) outputs.set(media.path, media);
    }
    const argument = vcpReadArgument(
      invocation.plugin,
      invocation.command,
      invocation.args
    );
    if (argument && mediaParts.length)
      input = await inspectVcpToolMedia(
        connection,
        argument,
        loadPolicy,
        false
      );
  }
  signal.throwIfAborted();
  if (!mediaParts.length && !outputs.size) return record ? result : value;

  const content: TextPart[] = [];
  const attachments = new Map<string, LocalMediaReference>();
  const candidates = input
    ? [input, ...outputs.values()]
    : [...outputs.values()];
  const hashes = new Map<string, Promise<string | undefined>>();
  let usedBytes = 0;
  let inlineIndex = 0;
  if (typeof value === "string") content.push({ type: "text", text: value });
  else if (!parts.length)
    content.push({
      type: "text",
      text:
        typeof result.result === "string"
          ? result.result
          : stringifyToolResult(result),
    });
  for (const part of parts) {
    signal.throwIfAborted();
    if (part.type === "text") {
      content.push({ type: "text", text: part.text });
      continue;
    }
    const url = part.image_url.url;
    if (/^https?:\/\//i.test(url)) {
      content.push({ type: "text", text: `VCP 媒体地址：${url}` });
      continue;
    }
    const header = /^data:((?:image|audio|video)\/[\w.+-]+);base64,/i.exec(url);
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
    usedBytes += base64.length;
    const bytes = Buffer.from(base64, "base64");
    const comparable = candidates.filter(
      (media) =>
        media.size === bytes.byteLength &&
        vcpToolMediaExtension(media.mimeType) === ext
    );
    if (comparable.length) {
      const inlineHash = createHash("sha256").update(bytes).digest("hex");
      let matched: LocalCandidate | undefined;
      for (const media of comparable) {
        let hash = hashes.get(media.path);
        if (!hash) {
          hash = mediaHash(media, signal);
          hashes.set(media.path, hash);
        }
        if ((await hash) === inlineHash) {
          matched = media;
          break;
        }
      }
      if (matched) {
        if (!attachments.has(matched.path))
          attachments.set(matched.path, projectedLocal(matched));
        continue;
      }
    }
    try {
      if (!importAsset) throw Error("资产库暂不可用");
      const { asset, path } = await importAsset(
        bytes,
        `vcp-attachment-${++inlineIndex}.${ext}`,
        invocation.plugin,
        signal
      );
      signal.throwIfAborted();
      if (
        asset.type === "image" ||
        asset.type === "audio" ||
        asset.type === "video"
      ) {
        attachments.set(asset.id, {
          id: asset.id,
          type: asset.type,
          mimeType: asset.mimeType,
          name: asset.name,
          size: asset.size,
          path,
          assetPath: asset.path,
          vcpToolAttachment: true,
        });
      } else throw Error("资产库未识别为媒体附件");
    } catch {
      signal.throwIfAborted();
      content.push({
        type: "text",
        text: "[VCP 媒体导入失败，请检查资产库后重试]",
      });
    }
  }
  for (const media of outputs.values())
    if (!attachments.has(media.path))
      attachments.set(media.path, projectedLocal(media));
  signal.throwIfAborted();

  if (nested && data) {
    const { content: _remoteContent, ...details } = data;
    result.data = details;
  }
  const localMedia = [...attachments.values()];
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
