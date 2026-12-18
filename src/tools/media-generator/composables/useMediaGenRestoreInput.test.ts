// Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0
import { builtinSheets, type SheetDraft } from "../sheetPresets";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMediaGenRestoreInput } from "./useMediaGenRestoreInput";

const { store } = vi.hoisted(() => ({
  store: {
    inputPrompt: "",
    sheetDraft: undefined as SheetDraft | undefined,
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

it("restores a short editable prompt without carrying the sheet into a legacy task", () => {
  const restore = useMediaGenRestoreInput();
  const input = {
    prompt: "展开后的长文",
    modelId: "m",
    profileId: "p",
    params: { prompt: "展开后的长文" },
  };
  restore(
    { ...input, sheetPlan: builtinSheets[0], editablePrompt: "冬天" },
    "image"
  );
  expect(store.inputPrompt).toBe("冬天");
  expect(store.sheetDraft?.cells[0].name).toBe("探头");
  store.sheetDraft!.cells[0].name = "修改";
  expect(builtinSheets[0].cells[0].name).toBe("探头");
  restore(input, "image");
  expect(store.sheetDraft).toBeUndefined();
  expect(store.inputPrompt).toBe(input.prompt);
});
