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

import yaml from "js-yaml";

type Warn = (message: string, error: unknown) => void;

/**
 * PNG 元数据解析结果
 */
export interface PngMetadataPayload {
  /** SillyTavern 格式的角色卡数据 (从 ccv3 或 chara 块解析) */
  stCharacter?: any;
  /** AIO Hub 自身的导出包数据 (从 aiob 块解析) */
  aioBundle?: any;
  /** 所有的原始文本块 */
  chunks: Record<string, string>;
}

/**
 * 获取 PNG 图片中所有的文本块 (tEXt/iTXt)
 * @param buffer 图片 buffer
 * @returns 关键字到文本内容的映射对象
 */
export const extractPngTextChunks = async (
  buffer: Uint8Array | ArrayBuffer,
  warn?: Warn
): Promise<Record<string, string>> => {
  const chunks: Record<string, string> = {};
  try {
    const uint8Buffer =
      buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const dataView = new DataView(
      uint8Buffer.buffer,
      uint8Buffer.byteOffset,
      uint8Buffer.byteLength
    );
    if (
      dataView.getUint32(0) !== 0x89504e47 ||
      dataView.getUint32(4) !== 0x0d0a1a0a
    ) {
      return chunks;
    }

    let offset = 8;
    while (offset < uint8Buffer.length) {
      const length = dataView.getUint32(offset);
      offset += 4;
      const type = new TextDecoder().decode(
        uint8Buffer.subarray(offset, offset + 4)
      );
      offset += 4;

      if (type === "tEXt") {
        const chunkData = uint8Buffer.subarray(offset, offset + length);
        const nullSeparatorIndex = chunkData.indexOf(0);
        if (nullSeparatorIndex !== -1) {
          const keyword = new TextDecoder().decode(
            chunkData.subarray(0, nullSeparatorIndex)
          );
          const text = new TextDecoder().decode(
            chunkData.subarray(nullSeparatorIndex + 1)
          );
          chunks[keyword] = text;
        }
      } else if (type === "iTXt") {
        const chunkData = uint8Buffer.subarray(offset, offset + length);
        let ptr = 0;
        const keywordEnd = chunkData.indexOf(0, ptr);
        if (keywordEnd !== -1) {
          const keyword = new TextDecoder("latin1").decode(
            chunkData.subarray(ptr, keywordEnd)
          );
          ptr = keywordEnd + 1;
          if (ptr + 2 <= chunkData.length) {
            const compressionFlag = chunkData[ptr++];
            ptr++; // Skip compression method
            const langTagEnd = chunkData.indexOf(0, ptr);
            if (langTagEnd !== -1) {
              ptr = langTagEnd + 1;
              const transKeywordEnd = chunkData.indexOf(0, ptr);
              if (transKeywordEnd !== -1) {
                ptr = transKeywordEnd + 1;
                if (compressionFlag === 0) {
                  const text = new TextDecoder("utf-8").decode(
                    chunkData.subarray(ptr)
                  );
                  chunks[keyword] = text;
                }
              }
            }
          }
        }
      }

      offset += length;
      offset += 4; // Skip CRC
      if (type === "IEND") break;
    }
  } catch (error) {
    warn?.("提取 PNG 文本块失败", error);
  }
  return chunks;
};

/**
 * 统一解析 PNG 中的所有相关元数据
 */
export const parsePngMetadata = async (
  buffer: Uint8Array | ArrayBuffer,
  warn?: Warn
): Promise<PngMetadataPayload> => {
  const chunks = await extractPngTextChunks(buffer, warn);
  return decodePngCardChunks(chunks, warn);
};

/** Older cards may have JSON directly in a text chunk. AIO exports use UTF-8 in base64. */
function decodeCardText(chunk: string): string {
  const raw = chunk.trim();
  if (raw.startsWith("{") || raw.startsWith("[")) return raw;
  const encoded = raw
    .replace(/^data:[^,]+,/, "")
    .replace(/\s+/g, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  return new TextDecoder().decode(
    Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
  );
}

export function decodePngCardChunks(
  chunks: Record<string, string>,
  warn?: Warn
): PngMetadataPayload {
  const result: PngMetadataPayload = { chunks };

  // 1. 解析 AIO Bundle (aiob) - 优先级最高
  if (chunks["aiob"]) {
    try {
      const decodedStr = decodeCardText(chunks["aiob"]);
      if (decodedStr.trim().startsWith("{")) {
        result.aioBundle = JSON.parse(decodedStr);
      } else {
        result.aioBundle = yaml.load(decodedStr);
      }
    } catch (e) {
      warn?.("解析 PNG aiob 块失败", e);
    }
  }

  // 2. 解析 ST 角色卡 (ccv3 / chara)
  const stChunk = chunks["ccv3"] || chunks["chara"];
  if (stChunk) {
    try {
      result.stCharacter = JSON.parse(decodeCardText(stChunk));
    } catch (e) {
      warn?.("解析 ST 角色卡数据失败", e);
    }
  }

  return result;
}
