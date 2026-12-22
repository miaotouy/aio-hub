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

import JSZip from "jszip";
import type { SketchProject, HybridSketchFile, HybridLayer } from "../types";
import type Konva from "konva";
import { decodeAssetBase64 } from "@/shared/assets/inline-data";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { canvasToBlob } from "./konva-export";
import {
  embedSketchImages,
  restoreSketchImages,
} from "./sketch-package-assets";

const logger = createModuleLogger("SketchPad/Packager");
const errorHandler = createModuleErrorHandler("SketchPad/Packager");

export interface PackagedSketch {
  manifest: HybridSketchFile;
  rasterLayers: Map<string, Uint8Array>; // layerId -> png bytes
}

// The marker belongs to the ZIP manifest. The saved project format stays at version 1.
type ArchiveManifest = HybridSketchFile & { embeddedAssets?: true };

function normalizeManifest(manifest: HybridSketchFile): void {
  delete manifest.project.thumbnailPath;
  const layerIds = new Set<string>();
  for (const layer of manifest.layers) {
    // IDs also become filenames when the imported project is saved.
    if (
      typeof layer?.id !== "string" ||
      !/^[\w-]+$/.test(layer.id) ||
      layerIds.has(layer.id)
    ) {
      throw new Error("草图包含无效的图层标识，请从原项目重新导出。");
    }
    layerIds.add(layer.id);
    if (layer.type === "object") {
      for (const object of layer.objects) {
        if (object.type === "image") delete object.cachedRelativePath;
      }
    } else if (layer.type === "raster") {
      layer.imagePath = "layers/" + layer.id + ".png";
      layer.imageFormat = "png";
    }
  }
}

function makeThumbnail(stage: Konva.Stage): ArrayBuffer {
  const overlay = stage.findOne(".overlay");
  const wasVisible = overlay?.visible();
  if (wasVisible) overlay?.hide();
  try {
    const base64 = stage.toDataURL({ pixelRatio: 1 }).split(",")[1];
    if (!base64) throw new Error("缩略图生成失败，请等待画布加载后重试。");
    return decodeAssetBase64(base64);
  } finally {
    if (wasVisible) overlay?.show();
  }
}

/**
 * 将草图项目打包为 .aiosk (ZIP) 格式的二进制数据
 */
export async function packageSketch(
  project: SketchProject,
  layers: HybridLayer[],
  canvases: Map<string, HTMLCanvasElement>,
  stage: Konva.Stage
): Promise<Uint8Array | null> {
  return await errorHandler.wrapAsync(
    async () => {
      const zip = new JSZip();
      const manifest = JSON.parse(
        JSON.stringify({
          version: 1,
          project,
          layers,
          assetRefs: [],
          embeddedAssets: true,
        })
      ) as ArchiveManifest;
      normalizeManifest(manifest);

      zip.file("thumbnail.png", makeThumbnail(stage));
      for (const layer of manifest.layers) {
        if (layer.type === "raster") {
          const canvas = canvases.get(layer.id);
          try {
            if (!canvas) throw new Error("位图画布尚未就绪");
            const blob = await canvasToBlob(canvas);
            zip.file(layer.imagePath, new Uint8Array(await blob.arrayBuffer()));
          } catch (cause) {
            throw new Error(
              `无法导出位图图层「${layer.name}」，请等待画布加载后重试。`,
              { cause }
            );
          }
        } else if (layer.type === "object") {
          zip.file(
            `layers/${layer.id}.json`,
            JSON.stringify(layer.objects, null, 2)
          );
        }
      }

      manifest.assetRefs = await embedSketchImages(zip, manifest.layers);
      zip.file("manifest.json", JSON.stringify(manifest, null, 2));

      const content = await zip.generateAsync({ type: "uint8array" });
      logger.info("草图打包成功", { id: project.id });
      return content;
    },
    { userMessage: "打包草图失败，请检查画布和引用图片后重试" }
  );
}

/**
 * 从 .aiosk (ZIP) 二进制数据中解包草图项目
 */
export async function unpackageSketch(
  data: Uint8Array
): Promise<PackagedSketch | null> {
  return await errorHandler.wrapAsync(
    async () => {
      const zip = await JSZip.loadAsync(data);
      const manifestFile = zip.file("manifest.json");
      if (!manifestFile) throw new Error("草图包缺少项目清单。");
      const { embeddedAssets, ...manifest } = JSON.parse(
        await manifestFile.async("string")
      ) as ArchiveManifest;
      if (
        manifest.version !== 1 ||
        !manifest.project ||
        !Array.isArray(manifest.layers) ||
        (embeddedAssets !== undefined && embeddedAssets !== true)
      ) {
        throw new Error("无法识别草图包格式，请更新应用后重试。");
      }
      normalizeManifest(manifest);

      const rasterLayers = new Map<string, Uint8Array>();
      for (const layer of manifest.layers) {
        if (layer.type !== "raster") continue;
        const bytes = await zip.file(layer.imagePath)?.async("uint8array");
        if (bytes?.byteLength) {
          rasterLayers.set(layer.id, bytes);
        } else if (embeddedAssets) {
          throw new Error(
            "包内缺少位图图层「" + layer.name + "」，请从原项目重新导出。"
          );
        }
      }

      await restoreSketchImages(zip, manifest, embeddedAssets === true);

      logger.info("草图解包成功", { id: manifest.project.id });
      return {
        manifest,
        rasterLayers,
      };
    },
    { userMessage: "解包草图失败，请确认文件完整，或从原项目重新导出" }
  );
}
