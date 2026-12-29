// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import type { Asset } from "../../types/asset-management";
import type { ToolCallContext } from "../tools/types";
import { inspectAssetMedia } from "./inspect-media";

const context: ToolCallContext = {
  signal: new AbortController().signal,
  taskId: "inspect",
  chatSessionId: "chat",
  referenceMediaAssetIds: ["attachment"],
  settings: {},
  reportProgress() {},
  async requestApproval() {},
};

it.each([
  ["audio", "audio/wav", "speech.wav"],
  ["video", "video/mp4", "clip.mp4"],
] as const)(
  "returns the same chat %s via sources and asset_id",
  async (type, mimeType, name) => {
    const asset: Asset = {
      id: "attachment",
      type,
      mimeType,
      name,
      path: `${type}/${name}`,
      size: 10,
      sourceModule: "llm-chat",
      createdAt: "2026-01-01",
      origins: [],
    };
    const getAsset = vi.fn(async () => asset);
    const file = fileURLToPath(import.meta.url);
    const inspect = inspectAssetMedia({
      getAsset,
      resolveAssetPath: async () => file,
    });
    const question = "Check the start";
    const current = await inspect.invoke(
      { sources: [asset.id], question },
      context
    );
    const legacy = await inspect.invoke(
      { asset_id: asset.id, question },
      context
    );
    expect(current).toEqual(legacy);
    expect(current).toMatchObject({
      success: true,
      assetIds: [asset.id],
      question,
      media: { type, mimeType, size: expect.any(Number) },
      localMedia: [
        { id: asset.id, type, mimeType, path: file, assetPath: asset.path },
      ],
    });
    const missing = inspectAssetMedia({
      getAsset,
      resolveAssetPath: async () => file + ".missing",
    });
    await expect(
      missing.invoke({ asset_id: asset.id }, context)
    ).rejects.toMatchObject({
      code: "MEDIA_ASSET_UNAVAILABLE",
    });
    getAsset.mockClear();
    const unrelated = { ...context, referenceMediaAssetIds: [] };
    await expect(
      inspect.invoke({ sources: [asset.id] }, unrelated)
    ).rejects.toThrow();
    expect(getAsset).not.toHaveBeenCalled();
  }
);

it("keeps the image inspector for library addresses and multi-image views", async () => {
  const getAsset = vi.fn(async () => null);
  const inspectImage = vi.fn(async () => ({ images: [] }));
  const inspect = inspectAssetMedia(
    { getAsset, resolveAssetPath: async () => "" },
    inspectImage
  );
  const ref = "aio-asset:/default/example";
  const question = "Check the background";
  await inspect.invoke({ ref, question }, context);
  await inspect.invoke({ sources: [ref], question }, context);
  expect(inspectImage.mock.calls).toEqual([
    [[ref], "auto", question, context],
    [[ref], "auto", question, context],
  ]);
  const sources = [ref, "workspace:image.png", "attachment"];
  await inspect.invoke({ sources, view: "contrast" }, context);
  expect(inspectImage).toHaveBeenLastCalledWith(
    sources,
    "contrast",
    "",
    context
  );
  expect(getAsset).not.toHaveBeenCalled();
});
