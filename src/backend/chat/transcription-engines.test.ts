// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import JSZip from "jszip";
import { ImageTranscriptionEngineCore } from "../transcription/engines/image";
import { AudioTranscriptionEngineCore } from "../transcription/engines/audio";
import { VideoTranscriptionEngineCore } from "../transcription/engines/video";
import { PdfTranscriptionEngineCore } from "../transcription/engines/pdf";
import { DocxTranscriptionEngineCore } from "../transcription/engines/docx";
import { DEFAULT_TRANSCRIPTION_CONFIG } from "../../shared/transcription/defaults";
import { createDocxParser } from "../../utils/docx-core";
import type {
  EngineContext,
  TranscriptionTask,
} from "../../shared/transcription/types";
import type {
  TranscriptionMediaPorts,
  ImageTranscriptionPorts,
  PdfTranscriptionPorts,
} from "../transcription/ports";
import type { LlmProfile, LlmModelInfo } from "../../types/llm-profiles";
import type { LlmRequestOptions } from "../../llm-apis/common";
import type { ImageBlock, OcrResult } from "../../shared/ocr/types";
const bytes = new Uint8Array([1, 2, 3]).buffer;
function context(
  type: TranscriptionTask["assetType"],
  extension: string = type
): EngineContext {
  const config = structuredClone(DEFAULT_TRANSCRIPTION_CONFIG);
  config.modelIdentifier = "profile:local:model";
  config.customPrompt = "extract {filename}";
  config.enableImageSlicer = false;
  for (const key of ["image", "audio", "video", "document"] as const)
    config[key].customPrompt = "";
  return {
    config,
    task: {
      id: "task",
      assetId: "asset",
      assetType: type,
      path: `media/2026/asset/file.${extension}`,
      filename: `file.${extension}`,
      status: "processing",
      retryCount: 0,
      createdAt: 0,
    },
  };
}
function fixture(
  capabilities: LlmModelInfo["capabilities"] = { vision: true }
) {
  const sendRequest = vi.fn(async (_request: LlmRequestOptions) => ({
    content: "Transcript",
  }));
  const profile = {
    id: "profile",
    models: [
      { id: "local:model", capabilities },
      { id: "override:model", capabilities },
    ],
  } as LlmProfile;
  const assets = {
    getAssetBinary: vi.fn(async () => bytes),
    getAssetBase64: vi.fn(async () => "AQID"),
    getAssetBasePath: vi.fn(async () => "C:/assets"),
    getAssetById: vi.fn(async () => null),
  };
  const ports: TranscriptionMediaPorts = {
    assets,
    sendRequest,
    getProfileById: (id) => (id === "profile" ? profile : undefined),
    getNetworkStrategy: () => "background",
    logger: { info() {}, debug() {}, error() {}, warn() {} },
    getFfmpegPath: () => "ffmpeg",
    stat: async () => ({ size: 20 * 1024 * 1024 }),
    checkFfmpeg: async () => true,
    probeMedia: async () => ({ duration: 30, hasAudio: true }),
    runFfmpegPlan: vi.fn(async () => {}),
    supportsFileUpload: () => true,
  };
  return { ports, assets, sendRequest, profile };
}
function block(id: string): ImageBlock {
  return {
    id,
    imageId: "asset",
    canvas: null,
    dataUrl: "data:image/png;base64,AQID",
    startY: 0,
    endY: 100,
    width: 100,
    height: 100,
  };
}
function ocr() {
  const runOcr = vi.fn(async (blocks: ImageBlock[]): Promise<OcrResult[]> =>
    blocks.map((block, index) => ({
      blockId: block.id,
      imageId: block.imageId,
      text: index ? "" : "Read text",
      status: index ? "error" : "success",
      error: index ? "Unreadable" : undefined,
    }))
  );
  const registry = {
    runOcr,
    listOcrExtensions: () => [],
    sliceImage: vi.fn(async () => ({
      blocks: [block("one"), block("two")],
      lines: [],
    })),
  };
  return {
    registry,
    runOcr,
    loadSmartOcrConfig: async () =>
      ({
        currentEngineType: "native",
        engineConfigs: { native: { name: "Native" } },
        slicerConfig: {},
        version: "2",
      }) as never,
    getCurrentEngineConfig: () => ({ type: "native", name: "Native" }) as const,
    createOcrRegistry: () => registry,
  };
}
it("runs image VLM slicing with host image resources, selected parameters and dimension limits", async () => {
  const state = fixture({ vision: true, maxImageDimension: 64 }),
    effects = ocr();
  const sourceText =
    '以下是转写原文：\n<think>文档中的标签</think>\n```json\n{"text":"正文"}\n```';
  state.sendRequest.mockResolvedValue({ content: sourceText });
  const dispose = vi.fn(),
    resized = new Uint8Array([4]).buffer;
  const ports: ImageTranscriptionPorts<{ image: true }> = {
    ...state.ports,
    ...effects,
    loadImage: async () => ({ img: { image: true }, dispose }),
    getImageDimensions: async () => ({
      width: 100,
      height: 100,
      byteLength: 3,
    }),
    resizeImage: vi.fn(async () => resized),
  };
  const ctx = context("image", "png");
  ctx.config.enableImageSlicer = true;
  ctx.task.overrideConfig = {
    image: {
      ...ctx.config.image,
      modelIdentifier: "profile:override:model",
      customPrompt: "Image prompt",
      additionalPrompt: "Keep lines",
      temperature: 0.7,
    },
  };
  const result = await new ImageTranscriptionEngineCore(ports).execute(ctx);
  expect(result.text).toBe(sourceText);
  expect(state.sendRequest).toHaveBeenCalledWith(
    expect.objectContaining({
      profileId: "profile",
      modelId: "override:model",
      temperature: 0.7,
      textResult: expect.objectContaining({ field: "text", allowEmpty: true }),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Image prompt\n\nKeep lines" },
            { type: "image", imageBase64: "BA==" },
            { type: "image", imageBase64: "BA==" },
          ],
        },
      ],
    })
  );
  expect(dispose).toHaveBeenCalledOnce();
});
it("keeps successful OCR blocks and releases image resources after OCR failure", async () => {
  const state = fixture(),
    effects = ocr(),
    dispose = vi.fn();
  const ports: ImageTranscriptionPorts<null> = {
    ...state.ports,
    ...effects,
    loadImage: async () => ({ img: null, dispose }),
    getImageDimensions: async () => ({ width: 1, height: 1, byteLength: 3 }),
    resizeImage: async (buffer) => buffer,
  };
  const ctx = context("image", "png");
  ctx.config.image.mode = "ocr";
  const engine = new ImageTranscriptionEngineCore(ports);
  expect(await engine.execute(ctx)).toMatchObject({
    text: "Read text",
    warning: "OCR 有 1 个切片识别失败",
  });
  effects.runOcr.mockRejectedValueOnce(Error("OCR unavailable"));
  await expect(engine.execute(ctx)).rejects.toThrow("OCR unavailable");
  expect(dispose).toHaveBeenCalledTimes(2);
});
it("converts STT audio to WAV and retains the prepared file for a retry", async () => {
  const state = fixture({ asr: true });
  const ctx = context("audio", "mp3");
  const engine = new AudioTranscriptionEngineCore(state.ports);
  expect(await engine.execute(ctx)).toMatchObject({ text: "Transcript" });
  expect(state.ports.runFfmpegPlan).toHaveBeenCalledWith(
    ctx.task,
    expect.objectContaining({
      inputPath: "C:/assets/" + ctx.task.path,
      outputPath: "C:/assets/" + ctx.task.path + "_stt.wav",
      args: expect.arrayContaining(["pcm_s16le"]),
    })
  );
  expect(state.sendRequest).toHaveBeenCalledWith(
    expect.objectContaining({
      profileId: "profile",
      modelId: "local:model",
      hasLocalFile: true,
      transcriptionInput: {
        audio: {
          kind: "local-file",
          path: "C:/assets/" + ctx.task.path + "_stt.wav",
          mediaType: "audio/wav",
          filename: "audio.wav",
        },
        prompt: "extract file.mp3",
      },
    })
  );
  await engine.execute(ctx);
  expect(state.ports.runFfmpegPlan).toHaveBeenCalledOnce();
});
it("keeps Responses video transcription on the original asset", async () => {
  const state = fixture({ video: true });
  state.profile.type = "openai-responses";
  await new VideoTranscriptionEngineCore(state.ports).execute(
    context("video", "mp4")
  );
  expect(state.ports.runFfmpegPlan).not.toHaveBeenCalled();
  expect(
    state.sendRequest.mock.calls[0][0].messages?.[0].content
  ).toContainEqual({
    type: "video",
    source: { type: "video_asset", assetId: "asset", mimeType: "video/mp4" },
  });
});
it("uses the compressed video and preserves its audio in the model input", async () => {
  const state = fixture({ video: true });
  const ctx = context("video", "mp4");
  expect(
    await new VideoTranscriptionEngineCore(state.ports).execute(ctx)
  ).toMatchObject({ text: "Transcript" });
  expect(state.ports.runFfmpegPlan).toHaveBeenCalledWith(
    ctx.task,
    expect.objectContaining({
      outputPath: "C:/assets/" + ctx.task.path + "_compressed.mp4",
      args: expect.arrayContaining(["aac"]),
    })
  );
  expect(state.sendRequest).toHaveBeenCalledWith(
    expect.objectContaining({
      hasLocalFile: true,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "extract file.mp4" },
            {
              type: "video",
              source: {
                type: "base64",
                media_type: "video/mp4",
                data:
                  "local-file://C:/assets/" + ctx.task.path + "_compressed.mp4",
              },
            },
          ],
        },
      ],
    })
  );
});
it("batches PDF vision pages in reading order", async () => {
  const state = fixture({ vision: true }),
    effects = ocr();
  const pages = Array.from({ length: 6 }, (_, index) => ({
    pageNumber: index + 1,
    base64: `page-${index + 1}`,
    width: 100,
    height: 100,
  }));
  const ports: PdfTranscriptionPorts = {
    ...state.ports,
    ...effects,
    convertPdfToImages: async () => pages,
  };
  const result = await new PdfTranscriptionEngineCore(ports).execute(
    context("document", "pdf")
  );
  expect(state.sendRequest).toHaveBeenCalledTimes(2);
  expect(state.sendRequest.mock.calls[0][0].messages?.[0].content).toEqual([
    expect.any(Object),
    ...pages
      .slice(0, 5)
      .map((page) => ({ type: "image", imageBase64: page.base64 })),
  ]);
  expect(state.sendRequest.mock.calls[1][0].messages?.[0].content).toEqual([
    expect.any(Object),
    { type: "image", imageBase64: "page-6" },
  ]);
  expect(result.text).toBe(
    "## 第 1 页-第 5 页\n\nTranscript\n---\n\n## 第 6 页-第 6 页\n\nTranscript"
  );
});
it("keeps PDF OCR page identity and partial-error warnings", async () => {
  const state = fixture(),
    effects = ocr();
  const ctx = context("document", "pdf");
  ctx.config.document.mode = "ocr";
  const result = await new PdfTranscriptionEngineCore({
    ...state.ports,
    ...effects,
    convertPdfToImages: async () =>
      [1, 2].map((pageNumber) => ({
        pageNumber,
        base64: "AQID",
        width: 100,
        height: 100,
      })),
  }).execute(ctx);
  expect(result).toMatchObject({
    text: "## 第 1 页\n\nRead text",
    warning: expect.stringContaining("1"),
  });
  expect(effects.runOcr.mock.calls[0][0].map((block) => block.id)).toEqual([
    "asset_page_0",
    "asset_page_1",
  ]);
});
it("extracts author DOCX text with the real Node parser without treating it as model output", async () => {
  const state = fixture();
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  );
  zip.file(
    "_rels/.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Author &lt;think&gt;literal&lt;/think&gt;</w:t></w:r></w:p></w:body></w:document>'
  );
  const doc = await zip.generateAsync({ type: "arraybuffer" });
  state.assets.getAssetBinary.mockResolvedValueOnce(doc);
  const parseDocx = createDocxParser({
    input: (buffer) => ({ buffer: Buffer.from(buffer) }),
    sanitizeHtml: (html) => html,
  });
  const result = await new DocxTranscriptionEngineCore({
    ...state.ports,
    parseDocx,
  }).execute(context("document", "docx"));
  expect(result.text).toContain("<think>literal</think>");
});
it.each([
  new Error("Batch failed"),
  "---[图片 1]---\nOnly first",
  "---[图片 1]---\nFirst\n---[图片 1]---\nDuplicate\n---[图片 2]---\nSecond",
  "---[图片 2]---\nSecond\n---[图片 1]---\nFirst",
  "---[图片 1]---\n\n---[图片 2]---\nSecond",
])(
  "recovers invalid DOCX image batches with per-image descriptions in the original document positions: %s",
  async (batch) => {
    const state = fixture();
    if (batch instanceof Error) state.sendRequest.mockRejectedValueOnce(batch);
    else state.sendRequest.mockResolvedValueOnce({ content: batch });
    state.sendRequest
      .mockResolvedValueOnce({ content: "First" })
      .mockResolvedValueOnce({ content: "Second" });
    const images = [1, 2].map((index) => ({
      index,
      placeholder: `[图片 ${index}]`,
      mimeType: "image/png",
      base64: "AQID",
      estimatedBytes: 3,
    }));
    const result = await new DocxTranscriptionEngineCore({
      ...state.ports,
      parseDocx: async () => ({
        text: "Before\n[图片 1]\nMiddle\n[图片 2]\nAfter",
        html: "",
        hasImages: true,
        images,
      }),
    }).execute(context("document", "docx"));
    expect(result.text).toBe(
      "Before\n> **[图片 1 转写]**\n> First\nMiddle\n> **[图片 2 转写]**\n> Second\nAfter"
    );
    expect(state.sendRequest).toHaveBeenCalledTimes(3);
  }
);
