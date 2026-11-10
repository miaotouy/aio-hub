// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
import type { LlmModelInfo, LlmProfile } from "../../types/llm-profiles";
import type { AgentAsset } from "../../shared/agents/types";
import {
  prepareDescriptionInput,
  resolveDescriptionBinding,
  type DescriptionResources,
} from "./asset-description-content";
const dimensions = vi.fn(),
  resize = vi.fn(),
  extract = vi.fn(),
  convert = vi.fn();
const ports: DescriptionResources = {
  images: { getImageDimensions: dimensions, resizeImage: resize },
  pdf: { extractText: extract, convert },
};
const model: LlmModelInfo = { id: "model", name: "Model", capabilities: {} };
const asset = (type: AgentAsset["type"], filename: string): AgentAsset => ({
  id: "asset",
  path: "assets/" + filename,
  filename,
  type,
});
const prepare = (
  type: AgentAsset["type"],
  filename: string,
  bytes: Uint8Array,
  selected = model
) =>
  prepareDescriptionInput(
    asset(type, filename),
    bytes,
    selected,
    new AbortController().signal,
    ports
  );
beforeEach(() => {
  vi.resetAllMocks();
  dimensions.mockResolvedValue({ width: 800, height: 600 });
  resize.mockResolvedValue(Uint8Array.from([4, 5]).buffer);
  extract.mockResolvedValue({ text: "第 1 页：\n预算内容", pageCount: 1 });
  convert.mockResolvedValue([{ base64: "BAU=" }]);
});
it.each([
  [
    "GIF",
    "R0lGODlhAgACAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgACAAAIBgABCAQQEAAh+QQACgAAACwAAAAAAgACAIEAAP8AAAAAAAAAAAAIBgABCAQQEAA7",
  ],
  [
    "WebP",
    "UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAAAAAAAAAEAAAEAAGQAAAJWUDhMDwAAAC8BQAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAEAAGQAAABWUDhMDwAAAC8BQAAABxDR//4HIqL/AQA=",
  ],
  [
    "APNG",
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAACAAAAAgAAAAAAAAAAAGQD6AAAAVWPHQAAABRJREFUeJxj/M/A8J+BgYGBiQEKAB8XAgJPlM6+AAAAGmZjVEwAAAABAAAAAgAAAAIAAAAAAAAAAABkA+gAAJomZckAAAAYZmRBVAAAAAJ4nGNkYPj/n4GBgYGJAQoAHRkCAunm7jEAAAAASUVORK5CYII=",
  ],
])(
  "preserves animated %s container bytes without flattening frames",
  async (_name, base64) => {
    expect(
      await prepare("image", "animation", Buffer.from(base64, "base64"))
    ).toEqual([{ type: "image", imageBase64: base64 }]);
    expect(resize).not.toHaveBeenCalled();
  }
);
it("uses bounded static-image conversion and rejects oversized codec fallback results", async () => {
  dimensions.mockResolvedValue({ width: 512, height: 384 });
  const selected = {
    ...model,
    capabilities: { vision: true, maxImageDimension: 512 },
  };
  expect(
    await prepare("image", "photo.png", Buffer.from([1, 2, 3]), selected)
  ).toEqual([{ type: "image", imageBase64: "BAU=" }]);
  expect(resize.mock.calls[0][1]).toMatchObject({
    maxWidth: 512,
    maxHeight: 512,
    format: "webp",
  });
  dimensions.mockResolvedValue({ width: 1024, height: 1024 });
  await expect(
    prepare("image", "photo.png", Buffer.from([1]), selected)
  ).rejects.toThrow("缩放失败");
});
it.each(["audio", "video"] as const)(
  "passes actual %s bytes to the multimodal request",
  async (type) => {
    const content = await prepare(type, "media", Buffer.from([1, 2, 3]));
    expect(content).toEqual([
      {
        type,
        source: {
          type: "base64",
          media_type: type === "audio" ? "audio/mpeg" : "video/mp4",
          data: "AQID",
        },
      },
    ]);
  }
);
it("uses native document input or sampled text and renders scanned pages only for vision models", async () => {
  const bytes = Buffer.from("pdf");
  expect(
    await prepare("file", "file.pdf", bytes, {
      ...model,
      capabilities: { document: true },
    })
  ).toEqual([
    {
      type: "document",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: bytes.toString("base64"),
      },
    },
  ]);
  expect(extract).not.toHaveBeenCalled();
  expect((await prepare("file", "file.pdf", bytes))[0]).toMatchObject({
    type: "text",
    text: expect.stringContaining("预算内容"),
  });
  expect(extract.mock.calls[0][1]).toMatchObject({
    maxPages: 12,
    sample: true,
  });
  extract.mockResolvedValue({
    text: "第 1 页：\n\n--- 分页 ---\n第 2 页：\n",
    pageCount: 100,
  });
  await expect(prepare("file", "file.pdf", bytes)).rejects.toThrow("扫描 PDF");
  expect(
    await prepare("file", "file.pdf", bytes, {
      ...model,
      capabilities: { vision: true },
    })
  ).toMatchObject([{ type: "text" }, { type: "image" }]);
  expect(convert.mock.calls[0][1]).toMatchObject({ maxPages: 4 });
});
it("keeps useful start/end excerpts and rejects binary, invalid UTF-8 and unsupported files", async () => {
  const content = await prepare(
    "file",
    "long.txt",
    Buffer.from("START" + "中".repeat(20000) + "END")
  );
  expect(content[0]).toMatchObject({
    type: "text",
    text: expect.stringContaining("START"),
  });
  expect(content[0]).toMatchObject({ text: expect.stringContaining("END") });
  for (const bytes of [Buffer.from([0xff]), Buffer.from([0, 1])])
    await expect(prepare("file", "bad.txt", bytes)).rejects.toThrow();
  await expect(prepare("file", "bad.bin", Buffer.from("body"))).rejects.toThrow(
    "文件格式"
  );
});
it("rejects stale or ASR-only explicit bindings instead of substituting a different model", () => {
  const profiles: LlmProfile[] = [
    {
      id: "profile",
      name: "P",
      enabled: true,
      type: "new-api",
      baseUrl: "https://fixture.invalid",
      apiKeys: [],
      models: [
        { id: "asr", name: "ASR", capabilities: { asr: true } },
        { id: "chat", name: "Chat", capabilities: {} },
      ],
    },
  ];
  expect(() =>
    resolveDescriptionBinding("profile:asr", profiles, "audio")
  ).toThrow("仅支持语音识别");
  expect(() =>
    resolveDescriptionBinding("profile:missing", profiles, "document")
  ).toThrow("失效");
  expect(
    resolveDescriptionBinding("profile:chat", profiles, "document").model.id
  ).toBe("chat");
});
