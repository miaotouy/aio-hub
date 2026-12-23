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

import type JSZip from "jszip";
import { assetManagerEngine } from "@/composables/useAssetManager";
import type { Asset } from "@/types/asset-management";
import { customMessage } from "@/utils/customMessage";
import { sanitizeFilename } from "@/utils/fileUtils";
import type {
  AssetRef,
  HybridLayer,
  HybridSketchFile,
  ImageObject,
} from "../types";

interface ImageUse {
  layerName: string;
  objects: ImageObject[];
}

function collectImages(layers: HybridLayer[]): Map<string, ImageUse> {
  const images = new Map<string, ImageUse>();
  for (const layer of layers) {
    if (layer.type !== "object") continue;
    for (const object of layer.objects) {
      if (object.type !== "image") continue;
      const use = images.get(object.assetId);
      if (use) {
        use.objects.push(object);
      } else {
        images.set(object.assetId, {
          layerName: layer.name,
          objects: [object],
        });
      }
    }
  }
  return images;
}

function imageEntry(assetId: string): string {
  return `assets/${encodeURIComponent(assetId)}.bin`;
}

function imageFileName(name: unknown): string {
  const basename = typeof name === "string" ? name.split(/[/\\]/).pop() : "";
  return sanitizeFilename(basename?.trim() ?? "") || "图片";
}

async function readLocalImage(assetId: string) {
  const asset = assetId ? await assetManagerEngine.getAssetById(assetId) : null;
  if (asset?.type !== "image" || !asset.path) throw new Error("图片资产已丢失");
  const base64 = await assetManagerEngine.getAssetBase64(asset.path);
  if (!base64) throw new Error("图片文件为空");
  return { asset, base64 };
}

function imageRef(asset: Asset, objects: ImageObject[]): AssetRef {
  return {
    assetId: asset.id,
    originalName: imageFileName(asset.name),
    hash: asset.metadata?.sha256 ?? "",
    usedBy: [...new Set(objects.map((object) => object.id))],
  };
}

export async function embedSketchImages(
  zip: JSZip,
  layers: HybridLayer[]
): Promise<AssetRef[]> {
  const refs: AssetRef[] = [];
  for (const [assetId, use] of collectImages(layers)) {
    try {
      const { asset, base64 } = await readLocalImage(assetId);
      zip.file(imageEntry(assetId), base64, { base64: true });
      refs.push(imageRef(asset, use.objects));
    } catch (cause) {
      throw new Error(
        `无法读取图层「${use.layerName}」中的原图，请补回图片后再导出。`,
        { cause }
      );
    }
  }
  return refs;
}

export async function restoreSketchImages(
  zip: JSZip,
  manifest: HybridSketchFile,
  embedded: boolean
): Promise<void> {
  const images = collectImages(manifest.layers);
  const archivedRefs = new Map(
    (manifest.assetRefs ?? []).map((ref) => [ref.assetId, ref])
  );
  const localRefs = new Map<string, AssetRef>();
  let missing = 0;

  function applyAsset(asset: Asset, objects: ImageObject[]) {
    for (const object of objects) {
      object.assetId = asset.id;
      object.cachedRelativePath = asset.path;
    }
    const ref = imageRef(asset, objects);
    const existing = localRefs.get(asset.id);
    if (existing) {
      existing.usedBy = [...new Set([...existing.usedBy, ...ref.usedBy])];
    } else {
      localRefs.set(asset.id, ref);
    }
  }

  if (embedded) {
    // Read every required entry before modifying the shared asset library.
    const pending = [];
    for (const [assetId, use] of images) {
      const name = imageFileName(archivedRefs.get(assetId)?.originalName);
      const bytes = await zip.file(imageEntry(assetId))?.async("arraybuffer");
      if (!bytes?.byteLength) {
        throw new Error(`包内缺少图片「${name}」，请从原项目重新导出。`);
      }
      pending.push({ bytes, name, objects: use.objects });
    }

    for (const { bytes, name, objects } of pending) {
      try {
        const asset = await assetManagerEngine.importAssetFromBytes(
          bytes,
          name,
          {
            sourceModule: "sketch-pad",
            generateThumbnail: true,
            enableDeduplication: true,
          }
        );
        if (asset.type !== "image") throw new Error("资产类型与图片不符");
        applyAsset(asset, objects);
      } catch (cause) {
        throw new Error(
          `无法导入图片「${name}」，请检查资产库后重试，或从原项目重新导出。`,
          { cause }
        );
      }
    }
  } else {
    // Legacy packages stored IDs only. Resolve those against the local catalog.
    for (const [assetId, use] of images) {
      try {
        const { asset } = await readLocalImage(assetId);
        applyAsset(asset, use.objects);
      } catch {
        missing++;
        const archived = archivedRefs.get(assetId);
        localRefs.set(assetId, {
          assetId,
          originalName: imageFileName(archived?.originalName),
          hash: typeof archived?.hash === "string" ? archived.hash : "",
          usedBy: [...new Set(use.objects.map((object) => object.id))],
        });
      }
    }
  }

  manifest.assetRefs = [...localRefs.values()];
  if (missing) {
    customMessage.warning({
      message: `旧版草图缺少 ${missing} 张原图，已显示占位。请在原资产库更新应用后重新导出，或手动补回图片。`,
      duration: 6000,
    });
  }
}
