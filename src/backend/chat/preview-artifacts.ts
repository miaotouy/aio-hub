// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatGenerationRead } from "../../shared/runtime/chat-generation";
import type { ChatSessionDetail } from "../../shared/chat/session";
import { getMessageText } from "../../shared/chat/content";
import { createHash } from "node:crypto";
import { generatedAssetOptions } from "../../background-runtime/host/generated-assets";
import type { AssetBytesImporter } from "../../shared/assets/inline-data";
import {
  parsePreviewEmbeds,
  type PreviewArtifact,
} from "../../shared/chat/preview-artifacts";
import type { Asset } from "../../types/asset-management";

export interface PreviewImage {
  bytes: Buffer;
  mimeType: string;
  /** Already present in the authorized conversation, or a new workspace image. */
  asset?: Asset;
  extension: string;
}

/** Execution-owned. The source and image ranges refer to the same read, never a live file. */
export interface PreviewSnapshot extends PreviewArtifact {
  images: Array<{
    start: number;
    end: number;
    parenthesize?: boolean;
    css?: boolean;
    image?: PreviewImage;
  }>;
}

function renderSource(
  snapshot: PreviewSnapshot,
  destinations?: Map<PreviewImage, string>
) {
  const inline = new Map<PreviewImage, string>();
  const cssImages = new Map<PreviewImage, number>();
  const parts: string[] = [];
  let cursor = 0;
  for (const { start, end, image, parenthesize, css } of snapshot.images) {
    // Missing images stay missing even if someone creates the file after preview.
    const urls = css || !destinations ? inline : destinations;
    if (image && !urls.has(image))
      urls.set(
        image,
        `data:${image.mimeType};base64,${image.bytes.toString("base64")}`
      );
    let url = image ? urls.get(image)! : "data:,";
    if (css) {
      if (image && snapshot.mode === "message") {
        if (!cssImages.has(image)) cssImages.set(image, cssImages.size);
        url = `var(--aio-preview-image-${cssImages.get(image)})`;
      } else url = `url(${url})`;
    }
    parts.push(
      snapshot.source.slice(cursor, start),
      parenthesize ? `(${url})` : url
    );
    cursor = end;
  }
  parts.push(snapshot.source.slice(cursor));
  return {
    source: parts.join(""),
    ...(cssImages.size && {
      cssImages: Array.from(cssImages.keys(), (image) => inline.get(image)!),
    }),
  };
}

export function inlinePreviewArtifact(
  snapshot: PreviewSnapshot
): PreviewArtifact {
  return {
    path: snapshot.path,
    mode: snapshot.mode,
    ...renderSource(snapshot),
  };
}

/** Only send the work with the delta closing its marker, or on a full stream replay. */
export function projectStreamingArtifacts(
  read: ChatGenerationRead,
  session: ChatSessionDetail,
  snapshots: ReadonlyMap<string, PreviewSnapshot>
) {
  const candidates = new Set<string>();
  for (const item of read.projection ?? []) candidates.add(item.nodeId);
  for (const event of read.events) {
    if (event.nodeId && event.delta?.includes("】"))
      candidates.add(event.nodeId);
  }
  for (const nodeId of candidates) {
    const node = session.nodes[nodeId];
    if (
      node?.role !== "assistant" ||
      node.metadata?.toolCallsRequested?.length ||
      node.metadata?.vcpResponse?.toolRequest
    )
      continue;
    const parts =
      read.projection?.find((item) => item.nodeId === nodeId)?.parts ??
      node.content;
    const text = getMessageText({ content: parts });
    if (!text.includes("【embed::workspace:")) continue;
    // Provider offsets are local to each part, while markers can span text parts.
    const closes = new Set<number>();
    if (!read.reconcile) {
      let base = 0;
      for (const part of parts) {
        if (part.type !== "text") continue;
        for (const event of read.events) {
          if (
            event.nodeId !== nodeId ||
            event.partId !== part.id ||
            !event.delta ||
            event.offset === undefined
          )
            continue;
          for (const match of event.delta.matchAll(/】/g))
            closes.add(base + event.offset + match.index);
        }
        base += part.text.length;
      }
    }
    const sent = new Set<string>();
    for (const { path, start } of parsePreviewEmbeds(text)) {
      const snapshot = snapshots.get(path);
      if (!snapshot || sent.has(path)) continue;
      if (!read.reconcile && !closes.has(text.indexOf("】", start))) continue;
      sent.add(path);
      (read.streamingArtifacts ??= []).push({
        nodeId,
        artifact: inlinePreviewArtifact(snapshot),
      });
    }
  }
}

/** Pass getMessageText(assistant) and only the successful previews from this execution. */
export async function deliverPreviewArtifacts(
  text: string,
  snapshots: ReadonlyMap<string, PreviewSnapshot>,
  importAssetFromBytes: AssetBytesImporter,
  signal?: AbortSignal
): Promise<{ artifacts: PreviewArtifact[]; assets: Asset[] }> {
  signal?.throwIfAborted();
  const artifacts: PreviewArtifact[] = [];
  const assets = new Map<string, Asset>();
  const imported = new Map<string, Asset>();
  const paths = new Set(parsePreviewEmbeds(text).map(({ path }) => path));
  for (const path of paths) {
    signal?.throwIfAborted();
    const snapshot = snapshots.get(path);
    if (!snapshot || snapshot.path !== path) continue;
    if (snapshot.mode !== "message") {
      // The HTML sandbox and standalone SVG have no access to the message resolver.
      artifacts.push(inlinePreviewArtifact(snapshot));
      continue;
    }
    const destinations = new Map<PreviewImage, string>();
    for (const { image, css } of snapshot.images) {
      if (!image || css || destinations.has(image)) continue;
      let asset = image.asset;
      if (!asset) {
        // Different previews may see different versions of the very same workspace path.
        const digest = createHash("sha256").update(image.bytes).digest("hex");
        const name = `preview-${digest}.${image.extension}`;
        asset = imported.get(name);
        if (!asset) {
          const bytes = new ArrayBuffer(image.bytes.byteLength);
          new Uint8Array(bytes).set(image.bytes);
          asset = await importAssetFromBytes(
            bytes,
            name,
            generatedAssetOptions("render_preview"),
            signal
          );
          signal?.throwIfAborted();
          imported.set(name, asset);
        }
      }
      assets.set(asset.id, asset);
      destinations.set(image, `【file::${asset.id}】`);
    }
    artifacts.push({
      path,
      mode: snapshot.mode,
      ...renderSource(snapshot, destinations),
    });
  }
  return { artifacts, assets: [...assets.values()] };
}
