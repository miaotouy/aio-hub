// Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMediaGenRestoreInput } from "./useMediaGenRestoreInput";

const { store } = vi.hoisted(() => ({
  store: {
    inputPrompt: "",
    currentConfig: { activeType: "image", types: {} as Record<string, any> },
    clearAttachments: vi.fn(),
    addAsset: vi.fn(),
  },
}));
vi.mock("../stores/mediaGenStore", () => ({ useMediaGenStore: () => store }));

beforeEach(() => {
  vi.clearAllMocks();
  store.currentConfig.types = Object.fromEntries(
    ["image", "video", "speech", "music"].map((type) => [
      type,
      { modelCombo: "", params: { negativePrompt: "old" } },
    ])
  );
});

describe("restoring media input", () => {
  it("restores the request and its original references, including channel and negative prompt", () => {
    const reference = { id: "reference", path: "images/ref.png" };
    useMediaGenRestoreInput()(
      {
        prompt: "saved prompt",
        negativePrompt: "saved negative",
        modelId: "model",
        profileId: "profile",
        params: { seed: 42, inputAttachments: [reference, null] },
      },
      "image"
    );
    expect(store.inputPrompt).toBe("saved prompt");
    expect(store.currentConfig.types.image).toEqual({
      modelCombo: "profile:model",
      params: {
        seed: 42,
        negativePrompt: "saved negative",
        inputAttachments: [reference, null],
      },
    });
    expect(store.clearAttachments).toHaveBeenCalledOnce();
    expect(store.addAsset).toHaveBeenCalledExactlyOnceWith(reference);
  });

  it("uses the channel saved in asset parameters and preserves the music task type", () => {
    useMediaGenRestoreInput()(
      {
        prompt: "song",
        modelId: "music-model",
        profileId: "",
        params: { profileId: "saved-profile", lyrics: "words" },
      },
      "music"
    );
    expect(store.currentConfig.activeType).toBe("music");
    expect(store.currentConfig.types.music.modelCombo).toBe(
      "saved-profile:music-model"
    );
    expect(store.currentConfig.types.music.params).toMatchObject({
      lyrics: "words",
      negativePrompt: "",
    });
    expect(store.addAsset).not.toHaveBeenCalled();
  });
});
