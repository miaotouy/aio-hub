// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises } from "@vue/test-utils";
import { effectScope } from "vue";
import { expect, it, vi } from "vitest";
import type { Asset } from "@/types/asset-management";
import { assetManagerEngine } from "../useAssetManager";
import { useAssetThumbnail } from "../useAssetThumbnail";

vi.mock("../useAssetManager", () => ({
  assetManagerEngine: {
    getAssetUrl: async () => "blob:audio",
    saveAssetThumbnail: vi.fn(),
  },
}));

it("falls back to audio after a broken cached frame and never saves an empty thumbnail", async () => {
  // jsdom 视频宽高默认为零，模拟纯音轨已就绪。
  const media = HTMLMediaElement.prototype;
  vi.spyOn(media, "load").mockImplementation(() => {});
  vi.spyOn(media, "pause").mockImplementation(() => {});
  vi.spyOn(media, "readyState", "get").mockReturnValue(media.HAVE_CURRENT_DATA);
  vi.spyOn(media, "src", "set").mockImplementation(function (
    this: HTMLMediaElement
  ) {
    this.dispatchEvent(new Event("loadeddata"));
  });
  const asset = {
    id: "a",
    type: "video",
    name: "audio.m4s",
    thumbnailPath: "a.jpg",
  } as Asset;
  const scope = effectScope();
  try {
    const preview = scope.run(() =>
      useAssetThumbnail(
        () => asset,
        () => "blob:cover"
      )
    )!;
    await flushPromises();
    expect(preview.displayUrl.value).toBe("blob:cover");
    preview.handleImageError();
    await flushPromises();
    expect(preview.iconType.value).toBe("audio");
    expect(preview.displayUrl.value).toBe("");
    expect(assetManagerEngine.saveAssetThumbnail).not.toHaveBeenCalled();
  } finally {
    scope.stop();
    vi.restoreAllMocks();
  }
});
