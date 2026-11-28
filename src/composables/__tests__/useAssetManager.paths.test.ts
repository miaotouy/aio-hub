// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
vi.mock("@/services/backend-assets-client", () => ({ invokeAsset: vi.fn() }));
import { beforeEach, expect, it, vi } from "vitest";
import { invokeAsset } from "@/services/backend-assets-client";
vi.mock("@/platform/native/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string, protocol: string) =>
    `${protocol}://localhost/${encodeURIComponent(path)}`,
}));
vi.mock("@/platform/native/events", () => ({ listen: vi.fn(), emit: vi.fn() }));
vi.mock("@/services/registry", () => ({ toolRegistryManager: {} }));
vi.mock("@/utils/audioSampler", () => ({
  sampleAudioWaveform: vi.fn(),
  needsWaveformSampling: vi.fn(),
}));
vi.mock("@/utils/customMessage", () => ({ customMessage: {} }));
import {
  assetManagerEngine,
  resetAssetBasePathCache,
} from "../useAssetManager";

const load = vi.mocked(invokeAsset);

beforeEach(() => {
  load.mockReset();
  resetAssetBasePathCache();
});

it("shares a pending asset directory lookup and caches its result", async () => {
  load.mockResolvedValueOnce("C:/assets");
  const values = await Promise.all([
    assetManagerEngine.getAssetBasePath(),
    assetManagerEngine.getAssetBasePath(),
  ]);
  expect(values).toEqual(["C:/assets", "C:/assets"]);
  await expect(assetManagerEngine.getAssetBasePath()).resolves.toBe(
    "C:/assets"
  );
  expect(load).toHaveBeenCalledExactlyOnceWith("get_asset_base_path");
});

it("can retry an unsuccessful asset directory lookup", async () => {
  load.mockRejectedValueOnce(new Error("temporary error"));
  await expect(assetManagerEngine.getAssetBasePath()).rejects.toThrow(
    "temporary error"
  );
  load.mockResolvedValueOnce("D:/assets");
  await expect(assetManagerEngine.getAssetBasePath()).resolves.toBe(
    "D:/assets"
  );
});

it("keeps the new directory after an older lookup settles following reset", async () => {
  let finish!: (path: string) => void;
  load.mockReturnValueOnce(
    new Promise<string>((resolve) => (finish = resolve))
  );
  const before = assetManagerEngine.getAssetBasePath();
  resetAssetBasePathCache();
  load.mockResolvedValueOnce("D:/new-assets");
  await expect(assetManagerEngine.getAssetBasePath()).resolves.toBe(
    "D:/new-assets"
  );
  finish("C:/old-assets");
  await expect(before).resolves.toBe("C:/old-assets");
  await expect(assetManagerEngine.getAssetBasePath()).resolves.toBe(
    "D:/new-assets"
  );
});

// The asset protocol must address the same file on POSIX, Windows drives and UNC shares.
it.each([
  [
    "/home/mty/AIO assets",
    "memory/图片 1.png",
    "/home/mty/AIO assets/memory/图片 1.png",
    false,
  ],
  [
    "/home/mty/assets/",
    "memory/image.png",
    "/home/mty/assets/memory/image.png",
    false,
  ],
  [
    "C:\\AIO assets",
    "memory\\image.png",
    "C:/AIO assets/memory/image.png",
    true,
  ],
  [
    "\\\\server\\share\\assets",
    "memory/image.png",
    "//server/share/assets/memory/image.png",
    true,
  ],
])("resolves an attachment under %s", (base, relative, expected, windows) => {
  const url = assetManagerEngine.convertToAssetProtocol(
    String(relative),
    String(base)
  );
  expect(url.startsWith("asset://localhost/")).toBe(true);
  const file = decodeURIComponent(url.slice("asset://localhost/".length));
  expect(windows ? file.replace(/\\/g, "/") : file).toBe(expected);
});
