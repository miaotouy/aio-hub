// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { formatVirtualTextAttachment } from "../../../../shared/chat/virtual-attachments";
import { fromVirtualTextAttachment } from "../../../../shared/chat/pipeline-attachment";
import type { PipelineContext } from "../../../../shared/chat/pipeline/types";
import { DEFAULT_SETTINGS } from "../../../../shared/chat/default-settings";
import { createContextAttachments } from "../../context-attachments";
import { createTranscriptionProcessor } from "./transcription-processor";
import { logger } from "../__tests__/ports";

const attachments = createContextAttachments(
  {
    getAttachmentBuffer: async (asset) => {
      if (asset.id !== "linked-file") throw Error("Unexpected file");
      return new TextEncoder().encode("文件全文").buffer;
    },
    getAssetById: async () => null,
    getImageDimensions: async () => {
      throw Error("Unexpected image");
    },
    invalidateTranscriptions: async () => {},
  },
  DEFAULT_SETTINGS,
  [],
  logger
);
const { transcriptionProcessor } = createTranscriptionProcessor({
  ...attachments,
  logger,
  errorHandler: {
    handle(error) {
      throw error;
    },
  },
  getTranscriptionManager: () => attachments.transcription,
});

const attachment = {
  id: "text",
  kind: "text" as const,
  title: "代码\n[材料]",
  text: "  {{literal}}\r\n```js\n😀\n```\n  ",
};

describe("message-owned text materials", () => {
  it.each([false, true])(
    "includes full material once with transcription enabled=%s",
    async (enabled) => {
      const context = {
        messages: [
          {
            role: "user",
            content: "问题",
            _attachments: [fromVirtualTextAttachment(attachment)],
          },
        ],
        agentConfig: { modelId: "model", profileId: "profile" },
        sharedData: new Map([["transcriptionConfig", { enabled }]]),
        logs: [],
      } as unknown as PipelineContext;
      await transcriptionProcessor.execute(context);
      const expected = "问题" + formatVirtualTextAttachment(attachment);
      expect(context.messages[0].content).toBe(expected);
      expect(expected).toContain("````\n" + attachment.text + "\n````");
      await transcriptionProcessor.execute(context);
      expect(context.messages[0].content).toBe(expected);
    }
  );
  // A converted file link inside a material must resolve in place and claim its transcription once.
  it("resolves file references inside materials without appending duplicate file text", async () => {
    const file = {
      id: "linked-file",
      type: "document" as const,
      name: "notes.txt",
      mimeType: "text/plain",
      source: { kind: "asset-library" as const, path: "texts/notes.txt" },
    };
    const material = { ...attachment, text: "引用：【file::linked-file】" };
    const fileText = "\n[文件: notes.txt]\n```\n文件全文\n```\n";
    const context = {
      messages: [
        {
          role: "user",
          content: "问题",
          _attachments: [fromVirtualTextAttachment(material), file],
        },
      ],
      agentConfig: { modelId: "model", profileId: "profile" },
      sharedData: new Map([["transcriptionConfig", { enabled: true }]]),
      logs: [],
    } as unknown as PipelineContext;
    await transcriptionProcessor.execute(context);
    expect(context.messages[0].content).toBe(
      "问题" +
        formatVirtualTextAttachment({ ...material, text: "引用：" + fileText })
    );
    expect(context.messages[0]._attachments).toEqual([]);
    await transcriptionProcessor.execute(context);
    expect(context.messages[0].content).toBe(
      "问题" +
        formatVirtualTextAttachment({ ...material, text: "引用：" + fileText })
    );
  });
});
