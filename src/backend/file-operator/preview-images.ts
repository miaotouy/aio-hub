// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { GENERATED_ASSET_MAX_BYTES } from "../../background-runtime/host/generated-assets";
import { isAssetReference } from "../../shared/agents/asset-refs";
import { htmlElementEnd } from "../../shared/content-transform/source";
import { MIME_TYPE_MAP } from "../../utils/fileTypeMetadata";
import type { PreviewImage, PreviewSnapshot } from "../chat/preview-artifacts";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import { assertChatMedia, type AssetMediaPorts } from "./inspect-media";
import type { PreviewArtifact } from "../../shared/chat/preview-artifacts";
import {
  Tokenizer,
  type TokenSourceRange,
} from "../../tools/rich-text-renderer/parser/Tokenizer";
import {
  decodeMarkdownEntities,
  normalizeReference,
} from "../../tools/rich-text-renderer/parser/utils/markdown-reference";
import {
  attachmentId,
  isResourceMedia,
} from "../../tools/rich-text-renderer/utils/messageResources";

export type PreviewAgentImageReader = (
  ref: string,
  context: ToolCallContext
) => Promise<PreviewImage>;

function previewMedia(ref: string) {
  return isAssetReference(ref) || isResourceMedia(ref);
}

/** Only replace image destinations. Links, example code and script strings keep their original text. */
function previewImageRanges({ source, mode }: PreviewArtifact) {
  const images: {
    start: number;
    end: number;
    ref: string;
    assetId?: string;
    parenthesize?: boolean;
    css?: boolean;
  }[] = [];
  if (
    !/workspace:|appdata:|file::|chat-workspaces|agent-asset:|aio-asset:/i.test(
      source
    )
  )
    return images;
  const ranges: TokenSourceRange[] = [];
  const tokens = new Tokenizer({ vcpFuzzyModeEnabled: false }).tokenize(
    source,
    ranges
  );
  const definitions = new Map<string, string>();
  for (const token of tokens)
    if (token.type === "reference_definition" && !definitions.has(token.label))
      definitions.set(token.label, token.href);
  const add = (start: number, end: number, ref: string) => {
    if (previewMedia(ref))
      images.push({ start, end, ref, assetId: attachmentId(ref) });
  };
  // CSS has no message media resolver. Capture literal workspace urls, ignoring
  // comments and string contents (for example, generated labels in ::before).
  const addCss = (css: string, offset: number, attribute: boolean) => {
    // The HTML parser decodes attribute entities before CSS sees the quotes.
    // Track source offsets so even quoted paths with spaces or parentheses stay intact.
    const offsets: number[] = [];
    if (attribute && css.includes("&")) {
      let decoded = "";
      for (const token of css.matchAll(
        /&(?:#[xX][\da-fA-F]{1,6}|#\d{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});|[\s\S]/g
      )) {
        const value =
          token[0].length > 1 ? decodeMarkdownEntities(token[0]) : token[0];
        for (let i = 0; i < value.length; i++) offsets.push(token.index);
        decoded += value;
      }
      offsets.push(css.length);
      css = decoded;
    }
    const urls =
      /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^\s'"()]+))\s*\)/gi;
    for (const match of css.matchAll(urls)) {
      const ref = match[1] ?? match[2] ?? match[3];
      if (!ref || (!/^workspace:/i.test(ref) && !isAssetReference(ref)))
        continue;
      const end = match.index + match[0].length;
      images.push({
        start: offset + (offsets[match.index] ?? match.index),
        end: offset + (offsets[end] ?? end),
        ref,
        css: true,
      });
    }
  };
  for (const [index, token] of tokens.entries()) {
    const { start } = ranges[index];
    if (token.type === "html_open") {
      const attr = token.tagName === "img" ? /^src$/i : /^(?:xlink:)?href$/i;
      for (const match of token.raw.matchAll(
        /\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g
      )) {
        const raw = match[2] ?? match[3] ?? match[4];
        const end =
          start +
          match.index +
          match[0].length -
          (match[4] === undefined ? 1 : 0);
        if (match[1].toLowerCase() === "style")
          addCss(raw, end - raw.length, true);
        else if (
          (token.tagName === "img" || token.tagName === "image") &&
          attr.test(match[1])
        )
          add(end - raw.length, end, decodeMarkdownEntities(raw.trim()));
      }
      if (token.tagName === "style" && !token.selfClosing) {
        const close = htmlElementEnd(tokens, index);
        if (tokens[close]?.type === "html_close") {
          const from = ranges[index].end;
          addCss(source.slice(from, ranges[close].start), from, false);
        }
      }
    }
    if (mode !== "message" || token.type !== "image_marker") continue;
    let close = index + 2;
    while (
      close < tokens.length &&
      tokens[close].type !== "link_text_close" &&
      tokens[close].type !== "newline" &&
      tokens[close].type !== "image_marker"
    )
      close++;
    if (tokens[close]?.type !== "link_text_close") continue;
    const after = ranges[close].end;
    if (tokens[close + 1]?.type === "link_url_open") {
      const url = tokens[close + 2];
      if (url?.type !== "text" || tokens[close + 3]?.type !== "link_url_close")
        continue;
      const raw = url.content.replace(/\s+"[^"]*"$/, "");
      add(after + 1, after + 1 + raw.length, raw.trim());
    } else if (definitions.size) {
      const label = /^\[([^\]\r\n]*)\]/.exec(source.slice(after));
      const key = label?.[1] || source.slice(start + 2, after - 1);
      const href = definitions.get(normalizeReference(key));
      if (href && previewMedia(href)) {
        // Rewrite the image use rather than the definition, which may also back a link.
        images.push({
          start: after,
          end: after + (label?.[0].length ?? 0),
          ref: href,
          assetId: attachmentId(href),
          parenthesize: true,
        });
      }
    }
  }
  return images;
}

type ReadWorkspace = (relative: string) => Promise<Buffer>;
async function readImage(
  ref: string,
  workspacePath: string | undefined,
  assetId: string | undefined,
  read: ReadWorkspace,
  media: AssetMediaPorts | undefined,
  context: ToolCallContext
): Promise<PreviewImage> {
  if (workspacePath !== undefined) {
    const extension = path.extname(workspacePath).slice(1).toLowerCase();
    const mimeType = MIME_TYPE_MAP[extension];
    if (typeof mimeType !== "string" || !mimeType.startsWith("image/"))
      throw new Error("请选择图片文件");
    const bytes = await read(workspacePath);
    if (!bytes.length) throw new Error("图片文件为空");
    return { bytes, mimeType, extension };
  }
  const relative = /^appdata:\/\//i.test(ref)
    ? decodeURIComponent(ref.slice(10))
    : undefined;
  const id = assetId ?? (relative && path.parse(relative).name);
  if (!id) throw new Error("请使用工作区路径或附件 ID");
  assertChatMedia([id], context);
  const asset = await media?.getAsset(id, context.signal);
  if (
    !media ||
    !asset ||
    asset.id !== id ||
    (relative !== undefined && asset.path !== relative) ||
    asset.type !== "image" ||
    !/^image\/[\w.+-]+$/i.test(asset.mimeType)
  )
    throw new Error("请重新发送图片附件");
  const filename = await media.resolveAssetPath(asset.path, context.signal);
  const stat = await fs.stat(filename);
  if (!stat.isFile() || !stat.size || stat.size > GENERATED_ASSET_MAX_BYTES)
    throw new Error("请检查图片大小");
  const bytes = await fs.readFile(filename, { signal: context.signal });
  return {
    bytes,
    mimeType: asset.mimeType,
    extension: path.extname(asset.path).slice(1),
    asset,
  };
}

/** Resolve local destinations once, before the host or the final message sees the work. */
export async function snapshotPreviewImages(
  artifact: PreviewArtifact,
  read: ReadWorkspace,
  media: AssetMediaPorts | undefined,
  context: ToolCallContext,
  readAgentImage?: PreviewAgentImageReader
) {
  const warnings: string[] = [];
  const images: PreviewSnapshot["images"] = [];
  const loaded = new Map<string, PreviewImage | undefined>();
  const cssImages = new Set<PreviewImage>();
  let size = Buffer.byteLength(artifact.source);
  for (const { ref, assetId, ...range } of previewImageRanges(artifact)) {
    context.signal.throwIfAborted();
    // Use the exact path passed to the workspace reader. Keep malformed URLs
    // separate from valid filenames containing a literal percent sign.
    let key = `ref:${ref}`;
    try {
      const workspacePath = /^workspace:/i.test(ref)
        ? decodeURIComponent(ref.slice(10))
        : undefined;
      if (workspacePath !== undefined) key = `workspace:${workspacePath}`;
      if (!loaded.has(key)) {
        if (isAssetReference(ref)) {
          if (!readAgentImage) throw new Error("当前环境无法读取角色素材");
          // 旧的“组/名称.png”也只在当前角色、指定组内精确解析。
          const scoped = ref.replace(
            /^agent-asset:\/\/([^/]+\/[^/]+)$/,
            "agent-asset://self/$1"
          );
          loaded.set(key, await readAgentImage(scoped, context));
        } else {
          loaded.set(
            key,
            await readImage(ref, workspacePath, assetId, read, media, context)
          );
        }
      }
    } catch (error) {
      context.signal.throwIfAborted();
      if (
        error instanceof ToolRuntimeError &&
        (error.code.startsWith("APPROVAL_") ||
          ["FILE_POLICY_CHANGED", "FILE_CHANGED", "FILE_PATH_CHANGED"].includes(
            error.code
          ))
      )
        throw error;
      if (!loaded.has(key) && warnings.length < 8)
        warnings.push(
          isAssetReference(ref)
            ? `角色图片加载失败：${ref.slice(0, 160)}，请用 query_assets 核对地址和素材库权限`
            : `图片加载失败：${ref.slice(0, 160)}，请检查文件、大小和访问权限`
        );
      loaded.set(key, undefined);
    }
    const image = loaded.get(key);
    if (image) {
      const shared = range.css && artifact.mode === "message";
      if (!shared || !cssImages.has(image))
        size += 4 * Math.ceil(image.bytes.length / 3);
      if (shared) cssImages.add(image);
    }
    if (size > GENERATED_ASSET_MAX_BYTES)
      throw new ToolRuntimeError(
        "PREVIEW_TOO_LARGE",
        "作品内联图片后过大，请缩小图片或拆分作品"
      );
    images.push({ ...range, image });
  }
  return { snapshot: { ...artifact, images }, warnings };
}
