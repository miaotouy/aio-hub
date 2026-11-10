// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmMessageContent } from "../../llm-apis/common";
import type { LlmModelInfo, LlmProfile } from "../../types/llm-profiles";
import type { AgentAsset } from "../../shared/agents/types";
import { PDF_PAGE_SEPARATOR } from "../../shared/pdf/text";
import {
  ASSET_DESCRIPTION_TYPE_LABELS,
  type DescriptionMediaType as TranscriptionMediaType,
} from "../../shared/runtime/agent-asset-descriptions";
import { parseModelCombo } from "../../utils/modelIdUtils";
import { extractOfficeText } from "../../background-runtime/documents/office-text";
import type { NodeContextImages } from "../../background-runtime/context/images";
import type { NodeContextPdf } from "../../background-runtime/context/pdf";
export interface DescriptionResources {
  images: Pick<NodeContextImages, "getImageDimensions" | "resizeImage">;
  pdf: Pick<NodeContextPdf, "extractText" | "convert">;
}
export const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_CHARS = 18000;
const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "yaml",
  "yml",
  "xml",
  "html",
  "htm",
  "log",
  "ini",
  "toml",
  "js",
  "ts",
  "py",
  "css",
  "sql",
  "srt",
  "vtt",
  "ass",
  "sh",
  "rs",
  "c",
  "cpp",
  "h",
  "vue",
]);

const ownedBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const output = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(output).set(bytes);
  return output;
};
const base64 = async (data: ArrayBuffer) =>
  Buffer.from(data).toString("base64");
export function resolveDescriptionBinding(
  identifier: string,
  profiles: LlmProfile[],
  type: TranscriptionMediaType
): { profile: LlmProfile; model: LlmModelInfo } {
  const label = ASSET_DESCRIPTION_TYPE_LABELS[type];
  if (!identifier)
    throw new Error(`请在转写服务配置中设置${label}模型或默认模型`);
  const [profileId, modelId] = parseModelCombo(identifier);
  const profile = profiles.find((item) => item.id === profileId);
  const model = profile?.models.find((item) => item.id === modelId);
  if (!profile || !profile.enabled || !model) {
    throw new Error(`${label}转写模型已失效，请在转写服务配置中重新选择`);
  }
  if (type === "image" && !model.capabilities?.vision) {
    throw new Error("图片描述需要视觉理解模型，请调整图片转写模型");
  }
  if (type === "audio" && !model.capabilities?.audio) {
    throw new Error(
      model.capabilities?.asr
        ? "当前音频模型仅支持语音识别，请在转写中选择支持音频理解的模型"
        : "音频描述需要音频理解模型，请调整音频转写模型"
    );
  }
  if (type === "video" && !model.capabilities?.video) {
    throw new Error("视频描述需要视频理解模型，请调整视频转写模型");
  }
  if (model.capabilities?.embedding || model.capabilities?.rerank) {
    throw new Error(`${label}描述需要对话模型，请调整转写模型`);
  }
  return { profile, model };
}

/** Preserve GIF containers and animated PNG/WebP before canvas conversion. */
export function shouldPreserveAnimation(buffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buffer);
  const signature = (offset: number, value: string) =>
    [...value].every(
      (char, index) => bytes[offset + index] === char.charCodeAt(0)
    );
  if (signature(0, "GIF87a") || signature(0, "GIF89a")) return true;

  const isPng = signature(0, "\x89PNG\r\n\x1a\n");
  const isWebp = signature(0, "RIFF") && signature(8, "WEBP");
  if (!isPng && !isWebp) return false;

  const view = new DataView(buffer);
  let offset = isPng ? 8 : 12;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(isPng ? offset : offset + 4, isWebp);
    const end = offset + length + (isPng ? 12 : 8);
    if (end > bytes.length) return false;
    if (signature(isPng ? offset + 4 : offset, isPng ? "acTL" : "ANIM"))
      return true;
    offset = end + (isWebp ? length % 2 : 0);
  }
  return false;
}

async function prepareImage(
  buffer: ArrayBuffer,
  model: LlmModelInfo,
  ports: DescriptionResources,
  signal: AbortSignal
) {
  // Keep original frames and dimensions; provider errors use the normal request path.
  if (shouldPreserveAnimation(buffer)) {
    return {
      type: "image" as const,
      imageBase64: await base64(buffer),
    };
  }
  const dimensions = await ports.images.getImageDimensions(buffer, signal);
  if (!dimensions.width || !dimensions.height)
    throw new Error("图片无法解码，请检查文件格式");
  const maxDimension = Math.min(
    model.capabilities?.maxImageDimension || 1024,
    1024
  );
  const resized = await ports.images.resizeImage(
    buffer,
    {
      maxWidth: maxDimension,
      maxHeight: maxDimension,
      format: "webp",
      quality: 0.9,
    },
    signal
  );
  // resizeImage can return the original bytes on failure; enforce the input limit here.
  const resultDimensions = await ports.images.getImageDimensions(
    resized,
    signal
  );
  if (
    !resultDimensions.width ||
    !resultDimensions.height ||
    resultDimensions.width > maxDimension ||
    resultDimensions.height > maxDimension
  ) {
    throw new Error("图片缩放失败，请缩小图片后重试");
  }
  return {
    type: "image" as const,
    imageBase64: await base64(resized),
  };
}

function textExcerpt(text: string): LlmMessageContent[] {
  const clean = text.replace(/\u0000/g, "").trim();
  if (!clean) throw new Error("文件中未提取到可描述的文字");
  const excerpt =
    clean.length > MAX_TEXT_CHARS
      ? `${clean.slice(0, 15000)}\n[中间内容省略]\n${clean.slice(-3000)}`
      : clean;
  return [
    {
      type: "text",
      text: `以下为文件内容${clean.length > MAX_TEXT_CHARS ? "节选" : ""}：\n${excerpt}`,
    },
  ];
}

async function preparePdf(
  buffer: ArrayBuffer,
  model: LlmModelInfo,
  signal: AbortSignal,
  ports: DescriptionResources
): Promise<LlmMessageContent[]> {
  if (model.capabilities?.document)
    return [
      {
        type: "document",
        source: {
          type: "base64",
          media_type: "application/pdf",
          data: await base64(buffer),
        },
      },
    ];
  const { text } = await ports.pdf.extractText(buffer, {
    maxPages: 12,
    sample: true,
    signal,
  });
  if (
    text
      .split(PDF_PAGE_SEPARATOR)
      .join(" ")
      .replace(/第 \d+ 页：/g, "")
      .trim()
  )
    return textExcerpt("PDF 抽样页面内容：" + text);
  if (!model.capabilities?.vision)
    throw Error("扫描 PDF 需要视觉或文档理解模型，请调整文档转写模型");
  const pages = await ports.pdf.convert(buffer, {
    scale: 1,
    maxPages: 4,
    signal,
  });
  signal.throwIfAborted();
  if (!pages.length) throw Error("PDF 页面读取失败");
  const content: LlmMessageContent[] = [
    { type: "text", text: "以下为 PDF 前四页内的页面预览，请据此概括。" },
  ];
  for (const page of pages) {
    signal.throwIfAborted();
    content.push(
      await prepareImage(
        ownedBuffer(Buffer.from(page.base64, "base64")),
        model,
        ports,
        signal
      )
    );
  }
  return content;
}
async function prepareDocument(
  asset: AgentAsset,
  buffer: ArrayBuffer,
  model: LlmModelInfo,
  signal: AbortSignal,
  ports: DescriptionResources
): Promise<LlmMessageContent[]> {
  const extension = asset.filename.split(".").pop()?.toLowerCase() || "";
  if (extension === "pdf" || asset.mimeType === "application/pdf")
    return preparePdf(buffer, model, signal, ports);
  if (["docx", "pptx", "xlsx"].includes(extension))
    return textExcerpt(
      await extractOfficeText(new Uint8Array(buffer), extension)
    );
  if (TEXT_EXTENSIONS.has(extension) || asset.mimeType?.startsWith("text/")) {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      throw new Error("文本编码无法识别，请转换为 UTF-8 后重试");
    }
    if (/[\x00-\x08\x0e-\x1f]/.test(text.slice(0, 4000)))
      throw new Error("文件包含二进制内容，请转换为文本后重试");
    return textExcerpt(text);
  }
  throw new Error(
    "暂时无法读取此文件格式，可转换为 PDF、DOCX、PPTX、XLSX 或 UTF-8 文本后重试"
  );
}

export async function prepareDescriptionInput(
  asset: AgentAsset,
  bytes: Uint8Array,
  model: LlmModelInfo,
  signal: AbortSignal,
  ports: DescriptionResources
): Promise<LlmMessageContent[]> {
  const buffer = ownedBuffer(bytes);
  signal.throwIfAborted();
  if (asset.type === "image")
    return [await prepareImage(buffer, model, ports, signal)];
  if (asset.type === "audio" || asset.type === "video")
    return [
      {
        type: asset.type,
        source: {
          type: "base64",
          media_type:
            asset.mimeType ||
            (asset.type === "audio" ? "audio/mpeg" : "video/mp4"),
          data: await base64(buffer),
        },
      },
    ];
  return prepareDocument(asset, buffer, model, signal, ports);
}
