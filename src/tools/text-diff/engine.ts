// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { inferLanguage } from "../../shared/tools/text-diff";
export {
  inferLanguage,
  generatePatch,
  formatPatchResult,
} from "../../shared/tools/text-diff";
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
import { readTextFile } from "@/platform/native/fs";
import type { FileReadResult } from "./types";
const logger = createModuleLogger("tools/text-diff/engine");
const errorHandler = createModuleErrorHandler("tools/text-diff/engine");
/**
 * 加载文件内容
 * @param filePath 文件路径
 * @returns 文件读取结果
 */
export async function loadFile(filePath: string): Promise<FileReadResult> {
  logger.debug("加载文件", { filePath });
  const result = await errorHandler.wrapAsync(
    async () => {
      const content = await readTextFile(filePath);
      if (content.length > 10 * 1024 * 1024) {
        logger.warn("文件较大", { size: content.length });
      }
      if (content.includes("\0")) {
        return {
          content: "",
          filePath,
          fileName: "",
          language: "plaintext",
          success: false,
          error: "不支持二进制文件",
        };
      }
      const fileName = filePath.split(/[/\\]/).pop() || "";
      const languageType = inferLanguage(filePath);
      logger.info("文件加载成功", {
        filePath,
        fileName,
        size: content.length,
        language: languageType,
      });
      return {
        content,
        filePath,
        fileName,
        language: languageType,
        success: true,
      };
    },
    {
      userMessage: "读取文件失败",
      showToUser: false,
    }
  );
  if (result === null) {
    return {
      content: "",
      filePath,
      fileName: "",
      language: "plaintext",
      success: false,
      error: "读取文件失败",
    };
  }
  return result;
}
