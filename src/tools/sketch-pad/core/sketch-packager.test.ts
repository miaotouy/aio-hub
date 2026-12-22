// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { Blob as NodeBlob } from "node:buffer";
import JSZip from "jszip";
import type Konva from "konva";
import { beforeEach, expect, it, vi } from "vitest";
import type { Asset } from "@/types/asset-management";
import { customMessage } from "@/utils/customMessage";
import type {
  ImageObject,
  ObjectLayer,
  RasterLayer,
  SketchProject,
} from "../types";
import { packageSketch, unpackageSketch } from "./sketch-packager";

const assets = vi.hoisted(() => ({
  getAssetById: vi.fn<(id: string) => Promise<Asset | null>>(),
  getAssetBase64: vi.fn<(path: string) => Promise<string>>(),
  importAssetFromBytes:
    vi.fn<
      (bytes: ArrayBuffer, name: string, options: unknown) => Promise<Asset>
    >(),
}));

vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: assets,
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { error: vi.fn(), warning: vi.fn() },
}));

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY/jPwPAfAAUAAf+rzjaJAAAAAElFTkSuQmCC";
const bluePng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY2Bg+P8fAAMCAf/EIAA6AAAAAElFTkSuQmCC";
const pngBytes = Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0));
const blueBytes = Uint8Array.from(atob(bluePng), (byte) => byte.charCodeAt(0));
const project: SketchProject = {
  id: "project-1",
  name: "草图",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  width: 64,
  height: 64,
  thumbnailPath: "C:/external/preview.png",
};
const stage = {
  findOne: () => undefined,
  toDataURL: () => "data:image/png;base64," + png,
} as unknown as Konva.Stage;

const layerBase = {
  name: "图层",
  visible: true,
  locked: false,
  opacity: 1,
  blendMode: "source-over",
} as const;
const raster: RasterLayer = {
  ...layerBase,
  id: "raster",
  type: "raster",
  imagePath: "C:/external/raster.png",
  imageFormat: "png",
};

function image(id: string, assetId: string): ImageObject {
  return {
    id,
    assetId,
    type: "image",
    x: 20,
    y: 30,
    width: 8,
    height: 10,
    rotation: 40,
    opacity: 0.5,
    locked: false,
    naturalWidth: 1,
    naturalHeight: 1,
    cachedRelativePath: "../external/" + assetId + ".png",
  };
}

function objectLayer(id: string, ...objects: ImageObject[]) {
  return { ...layerBase, type: "object", id, objects } satisfies ObjectLayer;
}

function asset(id: string): Asset {
  return {
    id,
    type: "image",
    name: id + ".png",
    path: "images/" + id + ".png",
    sourceModule: "sketch-pad",
    mimeType: "image/png",
    size: pngBytes.byteLength,
    createdAt: project.createdAt,
    origins: [],
    metadata: { sha256: "hash-for-" + id },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  assets.getAssetById.mockImplementation(async (id) => asset(id));
  assets.getAssetBase64.mockResolvedValue(png);
});

it("moves actual image bytes across libraries and merges references when the destination deduplicates", async () => {
  const first = image("first", "source-one");
  const second = image("second", "source-two");
  const third = image("third", "source-one");
  const fourth = image("fourth", "source-three");
  const objectLayers = [
    objectLayer("objects-one", first, second),
    objectLayer("objects-two", third, fourth),
  ];
  assets.getAssetBase64.mockImplementation(async (path) =>
    path === "images/source-two.png" ? bluePng : png
  );
  const canvas = {
    toBlob: (callback: BlobCallback) =>
      callback(new NodeBlob([pngBytes]) as unknown as Blob),
  } as HTMLCanvasElement;
  const bytes = await packageSketch(
    project,
    [...objectLayers, raster],
    new Map([[raster.id, canvas]]),
    stage
  );
  expect(bytes).not.toBeNull();
  expect(assets.getAssetBase64.mock.calls).toEqual([
    ["images/source-one.png"],
    ["images/source-two.png"],
    ["images/source-three.png"],
  ]);

  const zip = await JSZip.loadAsync(bytes!);
  expect(await zip.file("thumbnail.png")?.async("uint8array")).toEqual(
    pngBytes
  );
  const exported = JSON.parse(await zip.file("manifest.json")!.async("string"));
  expect(exported.assetRefs).toEqual([
    expect.objectContaining({
      assetId: "source-one",
      usedBy: ["first", "third"],
    }),
    expect.objectContaining({ assetId: "source-two", usedBy: ["second"] }),
    expect.objectContaining({ assetId: "source-three", usedBy: ["fourth"] }),
  ]);
  expect(exported.project.thumbnailPath).toBeUndefined();
  expect(exported.layers[0].objects[0].cachedRelativePath).toBeUndefined();
  expect(
    JSON.parse(await zip.file("layers/objects-one.json")!.async("string"))
  ).toEqual(exported.layers[0].objects);

  assets.getAssetById.mockClear().mockResolvedValue(null);
  assets.getAssetBase64.mockClear();
  const localRed = asset("destination-red");
  const localBlue = asset("destination-blue");
  assets.importAssetFromBytes.mockImplementation(async (_bytes, name) =>
    name === "source-two.png" ? localBlue : localRed
  );
  const result = await unpackageSketch(bytes!);

  expect(assets.getAssetById).not.toHaveBeenCalled();
  expect(assets.getAssetBase64).not.toHaveBeenCalled();
  expect(
    assets.importAssetFromBytes.mock.calls.map(([data, name, options]) => ({
      bytes: new Uint8Array(data),
      name,
      options,
    }))
  ).toEqual(
    ["source-one.png", "source-two.png", "source-three.png"].map((name) => ({
      bytes: name === "source-two.png" ? blueBytes : pngBytes,
      name,
      options: expect.objectContaining({
        sourceModule: "sketch-pad",
        enableDeduplication: true,
      }),
    }))
  );
  expect(result?.rasterLayers.get(raster.id)).toEqual(pngBytes);
  expect(result?.manifest.layers).toEqual([
    ...objectLayers.map((layer) => ({
      ...layer,
      objects: layer.objects.map((object) => {
        const local = object.assetId === "source-two" ? localBlue : localRed;
        return { ...object, assetId: local.id, cachedRelativePath: local.path };
      }),
    })),
    { ...raster, imagePath: "layers/raster.png" },
  ]);
  expect(result?.manifest.assetRefs).toEqual([
    {
      assetId: localRed.id,
      originalName: localRed.name,
      hash: localRed.metadata?.sha256,
      usedBy: ["first", "third", "fourth"],
    },
    {
      assetId: localBlue.id,
      originalName: localBlue.name,
      hash: localBlue.metadata?.sha256,
      usedBy: ["second"],
    },
  ]);
  expect(first).toMatchObject({
    assetId: "source-one",
    cachedRelativePath: "../external/source-one.png",
  });
});

it("opens an old package with local images and keeps placeholders for missing ones", async () => {
  const available = image("local-copy", "source-one");
  const missing = image("broken-copy", "source-two");
  assets.getAssetBase64
    .mockRejectedValueOnce(new Error("file missing"))
    .mockResolvedValueOnce(png);
  const zip = new JSZip();
  zip.file(
    "manifest.json",
    JSON.stringify({
      version: 1,
      project,
      layers: [objectLayer("objects", missing, available), raster],
      assetRefs: [],
    })
  );
  zip.file("layers/raster.png", pngBytes);

  const result = await unpackageSketch(
    await zip.generateAsync({ type: "uint8array" })
  );

  expect(result?.manifest.project.thumbnailPath).toBeUndefined();
  expect(result?.rasterLayers.get(raster.id)).toEqual(pngBytes);
  const layer = result?.manifest.layers[0];
  if (layer?.type !== "object") throw Error("Expected an object layer");
  const [brokenCopy, localCopy] = layer.objects;
  if (brokenCopy.type !== "image")
    throw Error("Expected a missing image reference");
  expect(brokenCopy.assetId).toBe("source-two");
  expect(brokenCopy.cachedRelativePath).toBeUndefined();
  expect(localCopy).toMatchObject({
    assetId: "source-one",
    cachedRelativePath: "images/source-one.png",
  });
  expect(result?.manifest.assetRefs).toEqual([
    expect.objectContaining({ assetId: "source-two", usedBy: ["broken-copy"] }),
    expect.objectContaining({ assetId: "source-one", usedBy: ["local-copy"] }),
  ]);
  expect(assets.getAssetBase64.mock.calls).toEqual([
    ["images/source-two.png"],
    ["images/source-one.png"],
  ]);
  expect(assets.importAssetFromBytes).not.toHaveBeenCalled();
  expect(customMessage.warning).toHaveBeenCalledTimes(1);
});

it("rejects a new package with an omitted image before registering the other images", async () => {
  const bytes = await packageSketch(
    project,
    [
      objectLayer(
        "objects",
        image("first", "source-one"),
        image("second", "source-two")
      ),
    ],
    new Map(),
    stage
  );
  expect(bytes).not.toBeNull();
  const zip = await JSZip.loadAsync(bytes!);
  zip.remove("assets/source-two.bin");
  assets.getAssetById.mockClear();

  await expect(
    unpackageSketch(await zip.generateAsync({ type: "uint8array" }))
  ).resolves.toBeNull();
  expect(assets.getAssetById).not.toHaveBeenCalled();
  expect(assets.importAssetFromBytes).not.toHaveBeenCalled();
  expect(customMessage.error).toHaveBeenCalledTimes(1);
});

it("reports an export failure when an image asset's original file cannot be read", async () => {
  assets.getAssetBase64.mockRejectedValue(new Error("file missing"));
  await expect(
    packageSketch(
      project,
      [objectLayer("objects", image("broken-copy", "source-one"))],
      new Map(),
      stage
    )
  ).resolves.toBeNull();
  expect(customMessage.error).toHaveBeenCalledTimes(1);
});
