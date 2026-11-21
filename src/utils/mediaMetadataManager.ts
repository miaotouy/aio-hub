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
import { MAGIC_WORD } from "./generatedMediaMetadataWriter";
import { extractPngTextChunks } from "./pngMetadataReader";

const logger = createModuleLogger("utils/mediaMetadataManager");

/**
 * 从媒体文件中提取数据
 */
export async function extractMetadata(
  buffer: ArrayBuffer,
  mimeType: string
): Promise<any | null> {
  if (mimeType === "image/png") {
    const chunks = await extractPngTextChunks(buffer);
    if (chunks["aiop"]) {
      try {
        // pngMetadataWriter 写入的是 Base64，但 Reader 读取的是原始文本（根据实现）
        // pngMetadataWriter 的实现是: const base64Data = btoa(unescape(encodeURIComponent(textData)));
        // pngMetadataReader 的实现是: const text = new TextDecoder().decode(chunkData.subarray(nullSeparatorIndex + 1));
        // 所以我们需要判断是否是 Base64
        const text = chunks["aiop"];
        if (text.startsWith("{")) return JSON.parse(text);

        try {
          const decoded = decodeURIComponent(escape(atob(text)));
          return JSON.parse(decoded);
        } catch {
          return JSON.parse(text);
        }
      } catch (e) {
        logger.warn("解析 PNG aiop 块失败", e);
      }
    }
  }

  // 检查通用模式 (从末尾往前读)
  const uint8 = new Uint8Array(buffer);
  if (uint8.length < 8) return null;

  const magic = new TextDecoder().decode(uint8.subarray(uint8.length - 4));
  if (magic === MAGIC_WORD) {
    const len = new DataView(uint8.buffer).getUint32(uint8.length - 8, false);
    if (uint8.length >= len + 8) {
      const jsonBytes = uint8.subarray(
        uint8.length - 8 - len,
        uint8.length - 8
      );
      try {
        const jsonString = new TextDecoder().decode(jsonBytes);
        return JSON.parse(jsonString);
      } catch (e) {
        logger.warn("解析文件尾部元数据失败", e);
      }
    }
  }

  return null;
}
