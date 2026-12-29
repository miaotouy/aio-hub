// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NodeContextAttachments } from "../../../../background-runtime/context/attachments";
import type { LlmMessageContent } from "../../../../llm-apis/types";
import type { PipelineContext } from "../../../../shared/chat/pipeline/types";
import type { ProcessableMessage } from "../../../../shared/chat/context";
import type { PipelineAttachment } from "../../../../shared/chat/pipeline-attachment";
import { toPipelineAttachment } from "../../../../shared/chat/pipeline-attachment";
import { DEFAULT_SETTINGS } from "../../../../shared/chat/default-settings";
import { executionNodes } from "../../execution-nodes";
import type { AssetResolverPorts } from "../service-ports";
import { logger, tokenPorts } from "../__tests__/ports";
import { createAssetResolver } from "./asset-resolver";
import { createSessionLoader } from "./session-loader";

const getAttachmentBuffer = vi.fn<AssetResolverPorts["getAttachmentBuffer"]>();
const getImageDimensions = vi.fn<AssetResolverPorts["getImageDimensions"]>();
const resizeImage = vi.fn<AssetResolverPorts["resizeImage"]>();
const ports: AssetResolverPorts = {
  logger,
  errorHandler: { handle() {} },
  getAttachmentBuffer,
  getImageDimensions,
  resizeImage,
  convertArrayBufferToBase64: async (bytes) =>
    Buffer.from(new Uint8Array(bytes)).toString("base64"),
  convertPdfToImages: async () => [{ base64: "pdf-page" }],
  processImageSlices: (_asset, buffer, _context, process) => process(buffer),
};
const assetResolver = createAssetResolver(ports);

beforeEach(() => {
  getAttachmentBuffer.mockReset().mockResolvedValue(new ArrayBuffer(1));
  getImageDimensions.mockReset().mockResolvedValue({ width: 10, height: 10 });
  resizeImage.mockReset();
});

const image = { type: "image" as const, imageBase64: "AA==" };
const attachment: PipelineAttachment = {
  id: "image",
  type: "image",
  name: "image.png",
  mimeType: "image/png",
  source: { kind: "inline", base64: "AA==", mimeType: "image/png" },
};
const mediaCases = [
  { type: "image", mimeType: "image/png", content: image },
  {
    type: "audio",
    mimeType: "audio/wav",

    content: {
      type: "audio",
      source: { type: "base64", media_type: "audio/wav", data: "AA==" },
    },
  },
  {
    type: "video",
    mimeType: "video/mp4",

    content: {
      type: "video",
      source: { type: "base64", media_type: "video/mp4", data: "AA==" },
    },
  },
  {
    type: "document",
    mimeType: "application/msword",

    content: {
      type: "document",
      source: {
        type: "base64",
        media_type: "application/msword",
        data: "AA==",
      },
    },
  },
] satisfies {
  type: PipelineAttachment["type"];
  mimeType: string;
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

describe("asset resolver media-only requests", () => {
  it("replays approved local bytes with the native exchange and reports a missing file on a later request", async () => {
    const root = await fs.mkdtemp(
      path.join(await fs.realpath(os.tmpdir()), "aio-tool-media-")
    );
    const file = path.join(root, "photo.png");
    const target = {
      adapterId: "openai-chat-completions" as const,
      profileId: "profile",
      modelId: "model",
    };
    const call = executionNodes.createNode({
      role: "assistant",
      parentId: "root",
      content: "",
      status: "complete",
    });
    const tool = executionNodes.createNode({
      role: "tool",
      parentId: call.id,
      content: "Local media read",
      status: "complete",
    });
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
    tool.localMedia = [
      {
        id: "photo",
        type: "image",
        name: "photo.png",
        path: file,
        mimeType: "image/png",
        size: 4,
        approvalGranted: true,
      },
    ];
    const replay = async () => {
      const reader = new NodeContextAttachments({
        root,
        getAssetRoot: async () => root,
        getLocalSecurity: async () => ({
          sandboxMode: "whitelist",
          allowedDirectories: [root],
          blackListRules: [{ path: file, type: "approve" }],
        }),
      });
      try {
        const ctx = context([]);
        ctx.detail.nodes = { [call.id]: call, [tool.id]: tool };
        ctx.detail.activeLeafId = tool.id;
        const resolver = createAssetResolver({
          ...ports,
          getAttachmentBuffer: (asset) =>
            reader.read(toPipelineAttachment(asset)),
        });
        Object.assign(ctx, { nativeToolTurn: { target } });
        await createSessionLoader(tokenPorts).execute(ctx);
        await resolver.execute(ctx);
        return ctx.messages;
      } finally {
        await reader.dispose();
      }
    };
    try {
      const bytes = Buffer.from([137, 80, 78, 71]);
      await fs.writeFile(file, bytes);
      expect(await replay()).toMatchObject([
        {
          nativeToolExchange: {
            messages: exchange.messages,
            appendAttachments: true,
          },
          content: [{ type: "image", imageBase64: bytes.toString("base64") }],
        },
      ]);
      await fs.unlink(file);
      expect(await replay()).toMatchObject([
        {
          nativeToolExchange: { messages: exchange.messages },
          content: [
            { type: "text", text: expect.stringContaining("photo.png") },
          ],
        },
      ]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("uses the active chat workspace even when a sibling has the same filename", async () => {
    const { openWorkspaceDirectory } =
      await import("../../../../background-runtime/host/tool-work-directory");
    const root = await fs.mkdtemp(
      path.join(await fs.realpath(os.tmpdir()), "aio-workspace-")
    );
    const reader = new NodeContextAttachments({
      root,
      sessionId: "mine",
      getAssetRoot: async () => root,
      getLocalSecurity: async () => ({
        sandboxMode: "whitelist",
        allowedDirectories: [],
        blackListRules: [],
      }),
    });
    try {
      const photo = async (id: string) => {
        const file = path.join(
          await openWorkspaceDirectory(root, id),
          "photo.webp"
        );
        await fs.writeFile(file, id);
        return {
          ...attachment,
          source: { kind: "local-file" as const, path: file },
        };
      };
      const mine = await photo("mine"),
        other = await photo("other");
      expect(Buffer.from(await reader.read(mine)).toString()).toBe("mine");
      await expect(reader.read(other)).rejects.toThrow();
    } finally {
      await reader.dispose();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["gemini-generate-content", "audio/mp4"],
    ["gemini-generate-content", "audio/ogg; codecs=opus"],
    ["openai-responses", "audio/matroska"],
  ] as const)(
    "sends converted %s tool audio with matching bytes and MIME for %s",
    async (adapterId, mimeType) => {
      const ctx = context([
        {
          role: "user",
          content: "inspect",
          _attachments: [
            {
              id: "inspect",
              name: "recording",
              type: "audio",
              mimeType,
              toolAssetMedia: true,
              source: { kind: "asset-library", path: "audio/inspect" },
            },
          ],
        },
      ]);
      ctx.sharedData.set("profile", {
        id: "test",
        type: "new-api",
        name: "Test",
        enabled: true,
        baseUrl: "https://example.invalid",
        apiKeys: [],
        models: [
          {
            id: "test",
            name: "Test",
            routing: { bindings: { chat: { adapterId } } },
          },
        ],
      });
      await createAssetResolver({
        ...ports,
        convertAudioToMp3: async () => Uint8Array.of(1, 2, 3),
      }).execute(ctx);
      expect(ctx.messages[0].content).toContainEqual({
        type: "audio",
        source: { type: "base64", media_type: "audio/mpeg", data: "AQID" },
      });
    }
  );

  it("keeps both uploads when their combined encoding exceeds 16 MiB", async () => {
    const video = {
      ...attachment,
      type: "video" as const,
      mimeType: "video/mp4",
      size: 7 * 1024 * 1024,
    };
    getAttachmentBuffer.mockResolvedValue(new ArrayBuffer(video.size));
    const input = context([
      {
        role: "user",
        content: "",
        _attachments: [video, { ...video, id: "next" }],
      },
    ]);
    await assetResolver.execute(input);
    expect(input.messages[0].content).toMatchObject([
      { type: "text", text: "[视频]" },
      { type: "video" },
      { type: "video" },
    ]);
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
    const next = { ...video, id: "next", name: "next.mp4" };
    const receipt =
      '{"task_id":"task","assetIds":["oversized","generated","next"]}';
    getAttachmentBuffer.mockResolvedValue(new ArrayBuffer(upload.size!));
    const input = context([
      {
        role: "tool",
        content: receipt,
        _attachments: [oversized, video, next],
      },
      { role: "user", content: "Check this upload", _attachments: [upload] },
    ]);
    await assetResolver.execute(input);
    expect(input.messages[0].content).toMatchObject([
      { type: "text", text: receipt },
      { type: "text", text: expect.stringContaining("oversized.mp4") },
      { type: "video" },
      { type: "text", text: expect.stringContaining("next.mp4") },
    ]);
    expect(input.messages[1].content).toContainEqual(
      expect.objectContaining({ type: "video" })
    );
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
    const label = { type: "text", text: "[图片] [音频] [视频] [文档]" };
    const media = mediaCases.map((item) => item.content);
    expect(complete.messages[0].content).toEqual([label, ...media]);
    const disabled = context(
      [{ role: "user", content: "", _attachments: attachments }],
      false
    );
    await assetResolver.execute(disabled);
    expect(disabled.messages[0].content).toEqual(media);

    getAttachmentBuffer.mockClear();
    const summary = context([
      { role: "user", content: "  ", _attachments: attachments },
    ]);
    Object.assign(summary, { previewPurpose: "statistics" });
    await assetResolver.execute(summary);
    expect(summary.messages[0].content).toEqual([label]);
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

  it("maps every image slice to the same preview attachment in send order", async () => {
    const ctx = context([
      { role: "user", content: "read", _attachments: [attachment] },
    ]);
    ctx.sharedData.set("isPreviewMode", true);
    const resolver = createAssetResolver({
      ...ports,
      async processImageSlices(_asset, _buffer, _ctx, process) {
        const top = await process(Uint8Array.of(1).buffer);
        const bottom = await process(Uint8Array.of(2).buffer);
        return [...top, ...bottom];
      },
    });
    await resolver.execute(ctx);
    expect(ctx.messages[0].content).toEqual([
      { type: "text", text: "read" },
      { type: "image", imageBase64: "AQ==" },
      { type: "image", imageBase64: "Ag==" },
    ]);
    expect(ctx.messages[0]._attachmentPreviews).toMatchObject([
      { id: attachment.id, contentIndices: [1, 2] },
    ]);
    expect(ctx.messages[0]._attachments?.[0].imageAnalysis?.sent).toHaveLength(
      2
    );
    expect(attachment.imageAnalysis).toBeUndefined();
  });

  it("handles structured mixed media without mutating the source or duplicating text and labels", async () => {
    const media = [...mediaCases.map(({ content }) => content), image];
    const original = [{ type: "text" as const, text: " \n " }, ...media];
    const ctx = context([{ role: "user", content: original }]);
    await assetResolver.execute(ctx);
    await assetResolver.execute(ctx);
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

  it("stops required attachments from silently becoming a text-only request", async () => {
    getAttachmentBuffer.mockRejectedValue(new Error("unavailable"));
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

  it("reports an unavailable tool attachment while still sending the other audio", async () => {
    getAttachmentBuffer.mockImplementation(async (asset) => {
      if (asset.id === "missing") throw new Error("unavailable");
      return new ArrayBuffer(1);
    });
    const audio = mediaCases[1];
    const ctx = context([
      {
        role: "user",
        content: "",
        _attachments: [
          {
            ...attachment,
            id: "missing",
            name: "missing.m4s",
            type: "audio",
            mimeType: "audio/mp4",
            source: { kind: "asset-library", path: "audio/missing.m4s" },
            toolAssetMedia: true,
          },
          { ...attachment, type: audio.type, mimeType: audio.mimeType },
        ],
      },
    ]);
    await assetResolver.execute(ctx);
    expect(ctx.messages[0].content).toEqual([
      audio.content,
      { type: "text", text: expect.stringContaining("missing.m4s") },
    ]);
  });

  it("reports image decoding failure with the attachment and original error", async () => {
    const cause = new Error("native image decoder unavailable");
    getImageDimensions.mockRejectedValueOnce(cause);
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
                  data: "AA==",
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
    getAttachmentBuffer.mockResolvedValue(original);
    getImageDimensions.mockImplementation(async (buffer) => ({
      ...(buffer === original
        ? { width: 4000, height: 3000 }
        : buffer === safe
          ? { width: 2048, height: 1536 }
          : { width: 1001, height: 751 }),
    }));
    resizeImage.mockImplementation(async (buffer) => {
      if (buffer === original) return safe;
      if (compressionFails) throw new Error("encoder failed");
      return compressed;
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
      {
        type: "image",
        imageBase64: Buffer.from(compressionFails ? safe : compressed).toString(
          "base64"
        ),
      },
    ]);
    expect(attachment.imageAnalysis).toBeUndefined();
  }
);
