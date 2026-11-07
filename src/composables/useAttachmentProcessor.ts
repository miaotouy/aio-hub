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

import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { createInlineDataProcessor } from "@/shared/assets/inline-data";
export type {
  ProcessedResult,
  ProcessOptions,
} from "@/shared/assets/inline-data";
const logger = createModuleLogger("useAttachmentProcessor");
const errorHandler = createModuleErrorHandler("useAttachmentProcessor");
export const processInlineData = createInlineDataProcessor({
  importAssetFromBytes: (bytes, name, options) =>
    assetManagerEngine.importAssetFromBytes(bytes, name, options),
  logger,
  reportError: (error, message, details) =>
    errorHandler.error(error, message, details),
});
export function useAttachmentProcessor() {
  return { processInlineData };
}
