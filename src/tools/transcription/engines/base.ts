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
import { invokeAsset } from "@/services/backend-assets-client";
import { assetManagerEngine } from "@/composables/useAssetManager";
import type { DerivedDataInfo } from "@/types/asset-management";
import { writeTextFile, mkdir } from "@/platform/native/fs";

export { getEffectiveConfig, getModelParams } from "../core/config";

/**
 * 保存转写结果到资产系统
 */
export async function saveTranscriptionResult(
  assetId: string,
  assetPath: string,
  text: string,
  modelId: string,
  isEmpty: boolean = false,
  warning?: string
): Promise<string> {
  // 构建保存路径: derived/{type}/{date}/{uuid}/transcription.md
  const pathParts = assetPath.split("/");
  if (pathParts.length < 3) {
    throw new Error(`无法解析资产路径结构: ${assetPath}`);
  }

  const typeDir = pathParts[0];
  const dateDir = pathParts[1];
  const derivedRelPath = `derived/${typeDir}/${dateDir}/${assetId}/transcription.md`;

  const basePath = await assetManagerEngine.getAssetBasePath();
  const fullPath = `${basePath}/${derivedRelPath}`.replace(/\\/g, "/");
  const dirPath = fullPath.substring(0, fullPath.lastIndexOf("/"));

  await mkdir(dirPath, { recursive: true });
  await writeTextFile(fullPath, text);

  const derivedInfo: DerivedDataInfo = {
    path: derivedRelPath,
    updatedAt: new Date().toISOString(),
    provider: modelId,
  };

  if (warning) {
    derivedInfo.warning = warning;
  } else if (isEmpty) {
    derivedInfo.warning = "模型返回空内容";
  }

  await invokeAsset("update_asset_derived_data", {
    assetId,
    key: "transcription",
    data: derivedInfo,
  });

  return derivedRelPath;
}

/**
 * 更新衍生数据状态
 */
export async function updateDerivedStatus(
  assetId: string,
  info: DerivedDataInfo
) {
  await invokeAsset("update_asset_derived_data", {
    assetId,
    key: "transcription",
    data: info,
  });
}
