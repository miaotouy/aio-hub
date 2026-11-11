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

export type {
  OcrEngineType,
  OcrEngineConfig,
  OcrResult,
} from "../../../shared/ocr/types";
export type {
  OcrImageInput,
  OcrRunOptions,
  OcrExtension,
} from "../../../shared/ocr/platform";

export { useOcrRunner } from "./runner";
export { useOcrExtensions } from "./extension-registry";
export { useOcrProfiles } from "./cloud/profiles";
export {
  migrateOcrEngineConfig,
  migratePluginOcrEngineConfig,
  resolveLegacyOcrContributionId,
} from "./config-migration";
export {
  createOcrImageFromDataUrl,
  imageBlockToOcrImage,
  ocrImageToPluginImage,
} from "../../../shared/ocr/image-input";

export { ocrImageToImageBlock } from "./adapters/image-block";
