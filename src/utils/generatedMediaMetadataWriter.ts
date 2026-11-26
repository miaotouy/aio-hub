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

import { embedDataIntoPng } from "./pngMetadataWriter";

export const MAGIC_WORD = "AIOP"; // AI OPeration parameters
const MAGIC_WORD_BYTES = new TextEncoder().encode(MAGIC_WORD);

/**
 * 将数据嵌入到媒体文件中 (PNG 使用 chunk，其他使用文件尾部追加)
 */
export async function embedMetadata(
  buffer: ArrayBuffer,
  mimeType: string,
  data: object,
  log: { warn(message: string, error?: unknown): void }
): Promise<ArrayBuffer> {
  const jsonString = JSON.stringify(data);

  if (mimeType === "image/png") {
    try {
      return await embedDataIntoPng(buffer, "aiop", jsonString);
    } catch (e) {
      log.warn("PNG 嵌入失败，退回到通用嵌入模式", e);
    }
  }

  // 通用模式：文件尾部追加
  // 结构: [ORIGINAL_DATA] + [JSON_DATA] + [4_BYTE_LEN] + [4_BYTE_MAGIC]
  const jsonBytes = new TextEncoder().encode(jsonString);
  const lenBytes = new Uint8Array(4);
  new DataView(lenBytes.buffer).setUint32(0, jsonBytes.length, false);

  const originalUint8 = new Uint8Array(buffer);
  const output = new ArrayBuffer(
    originalUint8.length + jsonBytes.length + 4 + 4
  );

  const newBuffer = new Uint8Array(output);
  newBuffer.set(originalUint8, 0);
  newBuffer.set(jsonBytes, originalUint8.length);
  newBuffer.set(lenBytes, originalUint8.length + jsonBytes.length);
  newBuffer.set(MAGIC_WORD_BYTES, originalUint8.length + jsonBytes.length + 4);

  return output;
}
