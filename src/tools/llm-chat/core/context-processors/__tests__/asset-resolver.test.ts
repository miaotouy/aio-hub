import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmMessageContent } from "@/llm-apis/common";
import type { PipelineContext } from "../../../../../shared/chat/pipeline/types";
import type { ProcessableMessage } from "../../../../../shared/chat/context";
import type { PipelineAttachment } from "../../../../../shared/chat/pipeline-attachment";
import { DEFAULT_SETTINGS } from "../../../../../shared/chat/default-settings";
import { assetResolver } from "../asset-resolver";
import {
  getImageDimensions,
  loadImageFromBuffer,
  resizeImage,
} from "@/utils/imageProcessor";
import { convertArrayBufferToBase64 } from "@/utils/base64";
import { planImageSlices } from "@/tools/smart-ocr/utils/imageSlicing";
import { getAttachmentBuffer } from "../../context-utils/attachment-binary";
import { createSessionLoader } from "@/backend/chat/pipeline/processors/session-loader";
import { executionNodes } from "@/backend/chat/execution-nodes";
import { singleNodeFixture } from "../../execution/__tests__/execution-fixture";
import type { ChatSessionDetail } from "@/shared/chat/session";

// 隔离转写设置的 UI 依赖，保留真实请求默认值。
vi.mock("@/tools/transcription/config", () => ({
  DEFAULT_TRANSCRIPTION_CONFIG: {},
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("../../context-utils/attachment-binary", () => ({
  getAttachmentBuffer: vi.fn(),
}));
vi.mock("@/utils/base64", () => ({
  convertArrayBufferToBase64: vi.fn(async () => "image-data"),
}));
vi.mock("@/utils/pdfUtils", () => ({
  convertPdfToImages: vi.fn(async () => [{ base64: "pdf-page" }]),
}));
vi.mock("@/utils/imageProcessor", () => ({
  getImageDimensions: vi.fn(async () => ({ width: 10, height: 10 })),
  resizeImage: vi.fn(),
  loadImageFromBuffer: vi.fn(),
}));

vi.mock("@/tools/smart-ocr/utils/imageSlicing", async (original) => ({
  ...(await original<typeof import("@/tools/smart-ocr/utils/imageSlicing")>()),
  planImageSlices: vi.fn(),
}));

const image = { type: "image" as const, imageBase64: "image-data" };
const attachment: PipelineAttachment = {
  id: "image",
  type: "image",
  name: "image.png",
  mimeType: "image/png",
  source: { kind: "inline", base64: "image-data", mimeType: "image/png" },
};
const mediaCases = [
  { type: "image", mimeType: "image/png", label: "[图片]", content: image },
  {
    type: "audio",
    mimeType: "audio/wav",
    label: "[音频]",
    content: {
      type: "audio",
      source: { type: "base64", media_type: "audio/wav", data: "image-data" },
    },
  },
  {
    type: "video",
    mimeType: "video/mp4",
    label: "[视频]",
    content: {
      type: "video",
      source: { type: "base64", media_type: "video/mp4", data: "image-data" },
    },
  },
  {
    type: "document",
    mimeType: "application/msword",
    label: "[文档]",
    content: {
      type: "document",
      source: {
        type: "base64",
        media_type: "application/msword",
        data: "image-data",
      },
    },
  },
] satisfies {
  type: PipelineAttachment["type"];
  mimeType: string;
  label: string;
  content: LlmMessageContent;
}[];

function context(
  messages: ProcessableMessage[],
  enabled = DEFAULT_SETTINGS.requestSettings.imageOnlyMessagePlaceholder
): PipelineContext {
  return {
    messages,
    settings: {
      ...DEFAULT_SETTINGS,
      requestSettings: {
        ...DEFAULT_SETTINGS.requestSettings,
        imageOnlyMessagePlaceholder: enabled,
      },
    },
    agentConfig: {
      id: "test",
      name: "test",
      profileId: "test",
      modelId: "test",
      createdAt: "2026-09-07",
    },
    index: {
      id: "test",
      name: "test",
      messageCount: 0,
      createdAt: "2026-09-07",
      updatedAt: "2026-09-07",
    },
    detail: {
      id: "test",
      updatedAt: "2026-09-07",
      nodes: {},
      rootNodeId: "root",
      activeLeafId: "root",
      history: [],
      historyIndex: -1,
    },
    capabilities: { vision: true },
    timestamp: 0,
    sharedData: new Map(),
    logs: [],
  };
}

describe("asset resolver media-only request compatibility", () => {
  beforeEach(() => {
    vi.mocked(getImageDimensions)
      .mockReset()
      .mockResolvedValue({ width: 10, height: 10, byteLength: 1 });
    vi.mocked(convertArrayBufferToBase64).mockClear();
    vi.mocked(getAttachmentBuffer)
      .mockReset()
      .mockResolvedValue(new ArrayBuffer(1));
  });

  it("sends locally read image bytes after the native tool result on the next model request", async () => {
    const target = {
      adapterId: "openai-chat-completions" as const,
      profileId: "profile",
      modelId: "model",
    };
    const root = executionNodes.createNode({
      role: "system",
      parentId: null,
      content: "",
      status: "complete",
    });
    const call = executionNodes.createNode({
      role: "assistant",
      parentId: root.id,
      content: "",
      status: "complete",
    });
    const tool = executionNodes.createNode({
      role: "tool",
      parentId: call.id,
      content: "Local media read",
      status: "complete",
    });
    tool.localMedia = [
      {
        id: "photo",
        type: "image",
        name: "photo.png",
        path: "C:/media/photo.png",
        mimeType: "image/png",
        size: 1,
        approvalGranted: true,
      },
    ];
    const exchange = {
      target,
      display: { assistant: "", result: "Local media read" },
      messages: [
        { role: "assistant" as const, content: "" },
        {
          role: "tool" as const,
          toolCallId: "read",
          content: "Local media read",
        },
      ],
    };
    tool.metadata = { nativeToolExchange: exchange };
    const answer = executionNodes.createNode({
      role: "assistant",
      parentId: tool.id,
      content: "",
      status: "waiting",
    });
    call.childrenIds = [tool.id];
    tool.childrenIds = [answer.id];
    const session: ChatSessionDetail = {
      id: "local-media",
      nodes: {
        [root.id]: root,
        [call.id]: call,
        [tool.id]: tool,
        [answer.id]: answer,
      },
      rootNodeId: root.id,
      activeLeafId: answer.id,
      updatedAt: "2026-12-06",
      history: [],
      historyIndex: -1,
    };
    const loader = createSessionLoader({
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      getContextTokenCalculator: () =>
        ({
          calculateTokens: async (text: string) => ({ count: text.length }),
        }) as never,
    });
    const sendRequest = vi.fn(async () => ({ content: "I can see the photo" }));
    const executor = singleNodeFixture({
      executePipeline: async (input) => {
        await loader.execute(input);
        await assetResolver.execute(input);
      },
      sendRequest,
      finalizeNode: async () => {},
      validateAndFixUsage: async () => {},
    });
    const result = await executor.execute({
      session,
      assistantNode: answer,
      currentPathToUserNode: [call, tool],
      agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
      executionAgent: context([]).agentConfig,
      effectiveUserProfile: null,
      abortController: new AbortController(),
      nativeTools: { adapterId: target.adapterId, declarations: [] },
    });
    expect(getAttachmentBuffer).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "photo",
        source: {
          kind: "local-file",
          path: "C:/media/photo.png",
          approvalGranted: true,
        },
      })
    );
    expect(sendRequest).toHaveBeenCalledOnce();
    expect(
      result.messagesForRequest.map(({ sourceKeys, ...message }) => message)
    ).toEqual([...exchange.messages, { role: "user", content: [image] }]);
    expect(sendRequest).toHaveBeenCalledWith(
      expect.objectContaining({ messages: result.messagesForRequest }),
      { referenceMediaAssetIds: [], collectibleMediaAssetIds: [] }
    );
    expect(tool.localMedia[0].path).toBe("C:/media/photo.png");
  });

  it("rejects combined inline media before reading the attachment that would overflow", async () => {
    const video = {
      ...attachment,
      type: "video" as const,
      mimeType: "video/mp4",
      size: 7 * 1024 * 1024,
    };
    vi.mocked(getAttachmentBuffer).mockResolvedValue(
      new ArrayBuffer(video.size)
    );
    const input = context([
      {
        role: "user",
        content: "",
        _attachments: [video, { ...video, id: "next" }],
      },
    ]);
    await expect(assetResolver.execute(input)).rejects.toThrow(
      "超出内联媒体大小限制"
    );
    expect(getAttachmentBuffer).toHaveBeenCalledTimes(1);
  });

  it("preserves tool receipts when media exceed the per-file or remaining budget", async () => {
    const video: PipelineAttachment = {
      id: "generated",
      name: "generated.mp4",
      type: "video",
      mimeType: "video/mp4",
      source: { kind: "asset-library", path: "generated.mp4" },
      size: 7 * 1024 * 1024,
      toolAssetMedia: true,
    };
    const upload: PipelineAttachment = {
      ...video,
      id: "upload",
      toolAssetMedia: undefined,
    };
    const oversized = {
      ...video,
      id: "oversized",
      name: "oversized.mp4",
      size: 10 * 1024 * 1024,
    };
    const receipt = '{"task_id":"task","assetIds":["generated","oversized"]}';
    vi.mocked(getAttachmentBuffer).mockResolvedValue(
      new ArrayBuffer(upload.size!)
    );
    const input = context([
      { role: "tool", content: receipt, _attachments: [video, oversized] },
      { role: "user", content: "Check this upload", _attachments: [upload] },
    ]);
    await assetResolver.execute(input);
    expect(input.messages[0].content).toEqual([
      { type: "text", text: receipt },
      { type: "text", text: expect.stringContaining("generated.mp4") },
      { type: "text", text: expect.stringContaining("oversized.mp4") },
    ]);
    expect(input.messages[1].content).toContainEqual(
      expect.objectContaining({ type: "video" })
    );
    expect(getAttachmentBuffer).toHaveBeenCalledExactlyOnceWith(upload);
  });

  // Summary tokens include the same media-only text labels as complete requests.
  // Binary reads belong to analysis/send; references stay available for metadata costs.
  it("preserves media-only labels and metadata while deferring summary binaries", async () => {
    const attachments = mediaCases.map(({ type, mimeType }) => ({
      ...attachment,
      id: type,
      type,
      mimeType,
      metadata: { width: 1200, height: 800, duration: 12 },
    }));
    const complete = context([
      { role: "user", content: "  ", _attachments: attachments },
    ]);
    complete.sharedData.set("isPreviewMode", true);
    await assetResolver.execute(complete);
    expect(complete.messages[0]._attachmentPreviews).toEqual(
      attachments.map((asset, index) => ({
        id: asset.id,
        name: asset.name,
        contentIndices: [index + 1],
      }))
    );
    expect(getAttachmentBuffer).toHaveBeenCalledTimes(attachments.length);
    const completeText = (
      complete.messages[0].content as LlmMessageContent[]
    ).filter((part) => part.type === "text");

    vi.mocked(getAttachmentBuffer).mockClear();
    const summary = context([
      { role: "user", content: "  ", _attachments: attachments },
    ]);
    Object.assign(summary, { previewPurpose: "statistics" });
    await assetResolver.execute(summary);
    expect(summary.messages[0].content).toEqual(completeText);
    expect(summary.messages[0]._attachments).toEqual(attachments);
    expect(getAttachmentBuffer).not.toHaveBeenCalled();
  });

  it("keeps summary text and the media-only placeholder setting", async () => {
    for (const [enabled, text] of [
      [false, ""],
      [true, "question"],
    ] as const) {
      const summary = context(
        [{ role: "user", content: text, _attachments: [attachment] }],
        enabled
      );
      Object.assign(summary, { previewPurpose: "statistics" });
      await assetResolver.execute(summary);
      expect(summary.messages[0].content).toEqual(
        text ? [{ type: "text", text }] : []
      );
      expect(summary.messages[0]._attachments).toEqual([attachment]);
    }
    expect(getAttachmentBuffer).not.toHaveBeenCalled();
  });

  it.each(mediaCases)(
    "adds text by default after resolving $type attachments",
    async ({ type, mimeType, label, content }) => {
      const ctx = context([
        {
          role: "user",
          content: "  ",
          _attachments: [{ ...attachment, type, mimeType }],
        },
      ]);
      await assetResolver.execute(ctx);
      expect(ctx.messages[0].content).toEqual([
        { type: "text", text: label },
        content,
      ]);
    }
  );

  it.each(mediaCases)(
    "keeps $type-only requests unchanged when disabled",
    async ({ type, mimeType, content }) => {
      const ctx = context(
        [
          {
            role: "user",
            content: "",
            _attachments: [{ ...attachment, type, mimeType }],
          },
        ],
        false
      );
      await assetResolver.execute(ctx);
      expect(ctx.messages[0].content).toEqual([content]);
    }
  );

  it("handles structured mixed media without mutating the source or duplicating text and labels", async () => {
    const media = [...mediaCases.map(({ content }) => content), image];
    const original = [{ type: "text" as const, text: " \n " }, ...media];
    const ctx = context([{ role: "user", content: original }]);
    await assetResolver.execute(ctx);
    const result = structuredClone(ctx.messages[0].content);
    await assetResolver.execute(ctx);
    expect(ctx.messages[0].content).toEqual(result);
    expect(ctx.messages[0].content).toEqual([
      { type: "text", text: "[图片] [音频] [视频] [文档]" },
      ...media,
    ]);
    expect(original).toEqual([{ type: "text", text: " \n " }, ...media]);
  });

  it("preserves body/transcription text, other roles and empty messages", async () => {
    const media = mediaCases.map(({ content }) => content);
    const messages: ProcessableMessage[] = [
      {
        role: "user",
        content: [{ type: "text", text: "正文或转写" }, ...media],
      },
      { role: "assistant", content: media },
      { role: "system", content: media },
      { role: "user", content: "" },
    ];
    const before = structuredClone(messages);
    await assetResolver.execute(context(messages));
    expect(messages).toEqual(before);
  });

  it("reports a missing local media file in model context", async () => {
    vi.mocked(getAttachmentBuffer).mockRejectedValueOnce(
      new Error("文件已移动或删除")
    );
    const ctx = context([
      {
        role: "user",
        content: "读取媒体成功",
        _attachments: [
          {
            ...attachment,
            source: { kind: "local-file", path: "C:/media/photo.png" },
          },
        ],
      },
    ]);
    await assetResolver.execute(ctx);
    expect(ctx.messages[0].content).toContainEqual({
      type: "text",
      text: expect.stringContaining("文件已移动或删除"),
    });
    expect(ctx.logs[0]).toMatchObject({
      level: "warn",
      details: { stage: "读取", sourceKind: "local-file" },
    });
  });

  it("stops required attachments from silently becoming a text-only request", async () => {
    vi.mocked(getAttachmentBuffer).mockRejectedValue(new Error("unavailable"));
    const ctx = context([
      {
        role: "user",
        content: "",
        _attachments: mediaCases.map(({ type, mimeType }) => ({
          ...attachment,
          type,
          mimeType,
        })),
      },
    ]);
    await expect(assetResolver.execute(ctx)).rejects.toMatchObject({
      code: "CONTEXT_DEPENDENCY_FAILED",
      cause: expect.objectContaining({ message: "unavailable" }),
      details: { assetId: attachment.id, stage: "读取" },
    });
  });

  it("keeps tool media optional and uses successfully resolved media for placeholder labels", async () => {
    vi.mocked(getAttachmentBuffer).mockImplementation(async (asset) => {
      if (asset.type === "image") throw new Error("unavailable");
      return new ArrayBuffer(1);
    });
    const audio = mediaCases[1];
    const ctx = context([
      {
        role: "user",
        content: "",
        _attachments: [
          { ...attachment, toolAssetMedia: true },
          { ...attachment, type: audio.type, mimeType: audio.mimeType },
        ],
      },
    ]);
    await assetResolver.execute(ctx);
    expect(ctx.messages[0].content).toEqual([
      { type: "text", text: "[音频]" },
      audio.content,
    ]);
  });

  it("reports image decoding failure with the attachment and original error", async () => {
    const cause = new Error("native image decoder unavailable");
    vi.mocked(getImageDimensions).mockRejectedValueOnce(cause);
    const ctx = context([
      {
        role: "user",
        content: "look at this",
        _attachments: [
          {
            ...attachment,
            source: { kind: "asset-library", path: "images/custom.png" },
          },
        ],
      },
    ]);
    await expect(assetResolver.execute(ctx)).rejects.toMatchObject({
      code: "CONTEXT_DEPENDENCY_FAILED",
      message: expect.stringContaining("image.png"),
      cause,
      details: {
        stage: "图片解码",
        sourcePath: "images/custom.png",
        readBytes: 1,
      },
    });
    expect(convertArrayBufferToBase64).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "uses the final PDF format when native document support is %s",
    async (document) => {
      const ctx = context([
        {
          role: "user",
          content: "",
          _attachments: [
            { ...attachment, type: "document", mimeType: "application/pdf" },
          ],
        },
      ]);
      ctx.sharedData.set("isPreviewMode", true);
      await assetResolver.execute({
        ...ctx,
        capabilities: { vision: true, document },
      });
      expect(ctx.messages[0]._attachmentPreviews).toEqual([
        { id: attachment.id, name: attachment.name, contentIndices: [1] },
      ]);
      expect(ctx.messages[0].content).toEqual(
        document
          ? [
              { type: "text", text: "[文档]" },
              {
                type: "document",
                source: {
                  type: "base64",
                  media_type: "application/pdf",
                  data: "image-data",
                },
              },
            ]
          : [
              { type: "text", text: "[图片]" },
              { type: "image", imageBase64: "pdf-page" },
            ]
      );
      const summary: PipelineContext = {
        ...context([
          {
            role: "user",
            content: "",
            _attachments: ctx.messages[0]._attachments,
          },
        ]),
        previewPurpose: "statistics",
        capabilities: { vision: true, document },
      };
      await assetResolver.execute(summary);
      expect(summary.messages[0].content).toEqual([
        { type: "text", text: document ? "[文档]" : "[图片]" },
      ]);
    }
  );
});

// Protect the public request order: split full-resolution images before both resize layers.
it("sends ordered slices through model safety resizing and Agent compression, preserving original references", async () => {
  const original = new ArrayBuffer(4);
  const slices = [new ArrayBuffer(2), new ArrayBuffer(3)];
  const ctx = context([
    { role: "user", content: "read", _attachments: [attachment] },
  ]);
  ctx.sharedData.set("isPreviewMode", true);
  ctx.settings.requestSettings.longImageSlicing = {
    enabled: true,
    aspectRatioThreshold: 3,
    minCutHeight: 680,
  };
  Object.assign(ctx.capabilities!, { maxImageDimension: 2048 });
  ctx.agentConfig.parameters = {
    imageCompression: {
      enabled: true,
      maxDimension: 1024,
      format: "jpeg",
      quality: 0.8,
    },
  };
  vi.mocked(getAttachmentBuffer).mockResolvedValue(original);
  vi.mocked(loadImageFromBuffer).mockResolvedValue({
    img: { naturalWidth: 1000, naturalHeight: 6000 } as HTMLImageElement,
    cleanup: vi.fn(),
  });
  vi.mocked(planImageSlices).mockReturnValue({
    width: 1000,
    height: 6000,
    lines: [],
    regions: [
      { startY: 0, endY: 3000 },
      { startY: 3000, endY: 6000 },
    ],
  });
  vi.mocked(getImageDimensions).mockImplementation(async (buffer) => ({
    width: 1000,
    height: buffer === original ? 6000 : 3000,
    byteLength: 1,
  }));
  vi.mocked(resizeImage)
    .mockClear()
    .mockImplementation(async (buffer) => buffer);
  let index = 0;
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob: (cb: (blob: Blob) => void) =>
      cb({ arrayBuffer: async () => slices[index++] } as Blob),
  };
  const spy = vi
    .spyOn(document, "createElement")
    .mockReturnValue(canvas as never);
  vi.mocked(convertArrayBufferToBase64).mockImplementation(
    async (buffer) => `slice-${buffer.byteLength}`
  );
  try {
    await assetResolver.execute(ctx);
    expect(ctx.messages[0].content).toEqual([
      { type: "text", text: "read" },
      { type: "image", imageBase64: "slice-2" },
      { type: "image", imageBase64: "slice-3" },
    ]);
    expect(ctx.messages[0]._attachmentPreviews).toEqual([
      { id: attachment.id, name: attachment.name, contentIndices: [1, 2] },
    ]);
    expect(vi.mocked(resizeImage).mock.calls).toEqual(
      slices.flatMap((buffer) => [
        [buffer, { maxWidth: 2048, maxHeight: 2048 }],
        [
          buffer,
          { maxWidth: 1024, maxHeight: 1024, format: "jpeg", quality: 0.8 },
        ],
      ])
    );
    expect(ctx.messages[0]._attachments).toEqual([
      {
        ...attachment,
        imageAnalysis: {
          original: { width: 1000, height: 6000, size: 4 },
          sent: [
            { width: 1000, height: 3000, size: 2 },
            { width: 1000, height: 3000, size: 3 },
          ],
        },
      },
    ]);
    expect(attachment.imageAnalysis).toBeUndefined();
  } finally {
    spy.mockRestore();
  }
});

it.each([false, true])(
  "reports actual image dimensions after resizing, compression failure=%s",
  async (compressionFails) => {
    const original = new ArrayBuffer(12);
    const safe = new ArrayBuffer(8);
    const compressed = new ArrayBuffer(3);
    const ctx = context([
      { role: "user", content: "read", _attachments: [attachment] },
    ]);
    ctx.settings.requestSettings.longImageSlicing = {
      ...ctx.settings.requestSettings.longImageSlicing,
      enabled: false,
    };
    Object.assign(ctx.capabilities!, { maxImageDimension: 2048 });
    ctx.agentConfig.parameters = {
      imageCompression: {
        enabled: true,
        maxDimension: 1024,
        format: "jpeg",
        quality: 0.8,
      },
    };
    vi.mocked(getAttachmentBuffer).mockResolvedValue(original);
    vi.mocked(getImageDimensions).mockImplementation(async (buffer) => ({
      ...(buffer === original
        ? { width: 4000, height: 3000 }
        : buffer === safe
          ? { width: 2048, height: 1536 }
          : { width: 1001, height: 751 }),
      byteLength: buffer.byteLength,
    }));
    vi.mocked(resizeImage).mockImplementation(async (buffer) => {
      if (buffer === original) return safe;
      if (compressionFails) throw new Error("encoder failed");
      return compressed;
    });
    vi.mocked(convertArrayBufferToBase64).mockImplementation(async (buffer) => {
      const bytes = buffer.byteLength;
      // 浏览器编码 Worker 会转移 ArrayBuffer 所有权。
      structuredClone(buffer, { transfer: [buffer] });
      return `encoded-${bytes}`;
    });

    await assetResolver.execute(ctx);

    expect(ctx.messages[0]._attachments?.[0].imageAnalysis).toEqual({
      original: { width: 4000, height: 3000, size: 12 },
      sent: [
        compressionFails
          ? { width: 2048, height: 1536, size: 8 }
          : { width: 1001, height: 751, size: 3 },
      ],
    });
    expect(ctx.messages[0].content).toEqual([
      { type: "text", text: "read" },
      { type: "image", imageBase64: `encoded-${compressionFails ? 8 : 3}` },
    ]);
    expect(attachment.imageAnalysis).toBeUndefined();
  }
);
