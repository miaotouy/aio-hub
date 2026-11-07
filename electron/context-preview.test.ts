// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from "vitest";
import {
  createAttachmentResolution,
  type AttachmentResolutionPorts,
} from "../src/tools/llm-chat/core/context-utils/attachment-resolution";
import { createPreviewBuilder } from "../src/tools/llm-chat/core/context-utils/preview-runtime";
import { ContextDependencyError } from "../src/tools/llm-chat/core/pipeline/errors";
import { createTextDecoder } from "../src/utils/encoding-core";
import type { PipelineContext } from "../src/tools/llm-chat/types/pipeline";
import type { PipelineAttachment } from "../src/tools/llm-chat/types/pipeline-attachment";
import type { Asset } from "../src/types/asset-management";
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const image: Asset = {
  id: "image",
  type: "image",
  name: "image.png",
  path: "images/image.png",
  mimeType: "image/png",
  size: 100,
  metadata: { width: 32, height: 32 },
  createdAt: "",
  origins: [],
  sourceModule: "test",
  importStatus: "complete",
};
function attachmentPorts(
  overrides: Partial<AttachmentResolutionPorts> = {}
): AttachmentResolutionPorts {
  return {
    logger,
    getAssetById: async () => image,
    getAttachmentBuffer: async () =>
      new TextEncoder().encode("文本附件").buffer,
    smartDecode: createTextDecoder(logger).smartDecode,
    isTextFile: (_name, mime) => mime === "text/plain",
    isDocxAssetLike: () => false,
    isPptxAssetLike: () => false,
    isXlsxAssetLike: () => false,
    parseDocx: async () => {
      throw Error("unexpected document parser");
    },
    parsePptx: async () => {
      throw Error("unexpected document parser");
    },
    parseXlsx: async () => {
      throw Error("unexpected document parser");
    },
    getTranscriptionManager: () => ({
      computeWillUseTranscription: () => false,
      getTranscriptionStatus: () => "none",
      getTranscriptionText: async () => null,
    }),
    ...overrides,
  };
}
const asAttachment = (asset: Asset): PipelineAttachment => {
  const { path, ...metadata } = asset;
  return { ...metadata, source: { kind: "asset-library", path } };
};
// Protects text/media/transcription selection and failure semantics across execution owners.
describe("portable attachment resolution", () => {
  it("decodes text, preserves virtual attachments and honors current transcription metadata", async () => {
    const latest = {
      ...image,
      metadata: {
        derived: {
          transcription: { path: "derived/result.txt", updatedAt: "now" },
        },
      },
    };
    const transcriptionAsset = vi.fn();
    const resolver = createAttachmentResolution(
      attachmentPorts({
        getAssetById: async () => latest,
        getTranscriptionManager: () => ({
          computeWillUseTranscription: (asset) => {
            transcriptionAsset(asset);
            return !!asset.metadata?.derived?.transcription?.path;
          },
          getTranscriptionStatus: () => "success",
          getTranscriptionText: async () => "图中文字",
        }),
      })
    );
    const virtual: PipelineAttachment = {
      id: "virtual",
      name: "clipboard",
      type: "text",
      mimeType: "text/plain",
      source: { kind: "message-text", text: "剪贴内容" },
    };
    const results = await resolver.resolveAttachmentsBatch(
      [
        {
          ...asAttachment(image),
          id: "text",
          type: "document",
          name: "file.txt",
          mimeType: "text/plain",
        },
        virtual,
        asAttachment(image),
      ],
      "model",
      "profile"
    );
    expect(
      results.map(({ type, rawText, source }) => ({ type, rawText, source }))
    ).toEqual([
      { type: "text", rawText: "文本附件", source: "file" },
      { type: "text", rawText: "剪贴内容", source: "file" },
      { type: "text", rawText: "图中文字", source: "transcription" },
    ]);
    expect(transcriptionAsset).toHaveBeenCalledWith(latest);
    expect(results[2].asset).toEqual(asAttachment(image));
  });
  it("keeps damaged-file fallback but propagates a missing required context dependency", async () => {
    const text = {
      ...asAttachment(image),
      type: "document" as const,
      name: "file.txt",
      mimeType: "text/plain",
    };
    const fallback = createAttachmentResolution(
      attachmentPorts({
        getAttachmentBuffer: async () => {
          throw new Error("damaged file");
        },
      })
    );
    expect(
      await fallback.resolveAttachmentContent(text, "model", "profile")
    ).toMatchObject({ type: "media", asset: text });
    const missing = new ContextDependencyError("document service unavailable");
    const required = createAttachmentResolution(
      attachmentPorts({
        getAttachmentBuffer: async () => {
          throw missing;
        },
      })
    );
    await expect(
      required.resolveAttachmentsBatch([text], "model", "profile")
    ).rejects.toBe(missing);
  });
});
// Protects the user-visible preview totals, persisted model metadata and request-side media dimensions.
it("builds preview from processed messages and the current request's media without loading renderer services", async () => {
  const requestImage = {
    ...asAttachment(image),
    metadata: { width: 16, height: 16 },
  };
  const context = {
    messages: [
      {
        role: "system",
        content: "preset",
        sourceType: "agent_preset",
        sourceIndex: 0,
      },
      {
        role: "user",
        content: "cut",
        sourceType: "session_history",
        sourceId: "node",
        _attachments: [requestImage],
      },
    ],
    index: { id: "session" },
    detail: {
      id: "session",
      nodes: {
        node: {
          id: "node",
          content: "the original long message",
          attachments: [image],
        },
      },
    },
    agentConfig: {
      id: "agent",
      name: "Agent",
      modelId: "model",
      profileId: "profile",
      parameters: { imageCompression: { enabled: true, maxDimension: 24 } },
    },
    settings: { transcription: { enabled: false } },
    capabilities: { vision: true, maxImageDimension: 48 },
    timestamp: 1234,
    logs: [],
    sharedData: new Map([
      [
        "profile",
        {
          name: "Saved profile",
          models: [{ id: "model", name: "Saved model" }],
        },
      ],
    ]),
  } as unknown as PipelineContext;
  const calculateMessageTokens = vi.fn(async (text, _id, attachments) => ({
    count: text.length + attachments.length * 100,
    isEstimated: false,
  }));
  const builder = createPreviewBuilder({
    getContextTokenCalculator: () =>
      ({
        calculateTokens: async (text) => ({
          count: text.length,
          isEstimated: false,
        }),
        calculateMessageTokens,
      }) as any,
    resolveAttachmentsBatch:
      createAttachmentResolution(attachmentPorts()).resolveAttachmentsBatch,
    getAssetById: async () => image,
    transcription: { getTranscriptionStatus: () => "none" },
    media: { calculateAudioTokens: () => 1, calculateVideoTokens: () => 1 },
  });
  const preview = await builder.buildPreviewDataFromContext(context);
  expect(preview.presetMessages[0]).toMatchObject({
    content: "preset",
    tokenCount: 6,
  });
  expect(preview.chatHistory[0]).toMatchObject({
    content: "cut",
    charCount: 3,
    tokenCount: 103,
  });
  expect(preview.statistics).toMatchObject({
    totalCharCount: 9,
    totalTokenCount: 109,
    textTokenCount: 9,
  });
  expect(preview.agentInfo).toMatchObject({
    modelName: "Saved model",
    profileName: "Saved profile",
  });
  expect(calculateMessageTokens).toHaveBeenCalledWith(
    "",
    "model",
    [requestImage],
    { maxImageDimension: 24 }
  );
});
