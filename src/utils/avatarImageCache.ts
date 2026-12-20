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

import { reactive } from "vue";
import { inferMimeTypeFromExtension } from "./fileTypeMetadata";
import { invoke } from "@/platform/native/core";
import { readAgentPrivateResource } from "@/services/agent-private-resource-reader";

const cache = reactive(
  new Map<
    string,
    {
      blobUrl: string;
      refCount: number;
      timeoutId?: ReturnType<typeof setTimeout>;
    }
  >()
);

const CACHE_EXPIRATION_MS = 30000; // 30秒缓存过期时间

/**
 * 同步尝试获取已缓存的 Blob URL
 * 如果缓存命中，会增加引用计数并取消待删除定时器
 */
export function acquireBlobUrlSync(src: string): string | null {
  const cached = cache.get(src);
  if (cached) {
    // 如果有待删除定时器，取消它
    if (cached.timeoutId) {
      clearTimeout(cached.timeoutId);
      cached.timeoutId = undefined;
    }
    cached.refCount++;
    return cached.blobUrl;
  }
  return null;
}

/**
 * 获取给定 appdata:// 路径的 Blob URL
 * 会返回缓存的 URL 或创建新的 URL
 * 管理引用计数
 * @param src appdata:// 路径
 * @returns Blob URL，失败时返回 null
 */
export async function acquireBlobUrl(src: string): Promise<string | null> {
  // 先尝试同步获取
  const syncUrl = acquireBlobUrlSync(src);
  if (syncUrl) return syncUrl;

  try {
    let bytes: number[] | Uint8Array;

    if (src.startsWith("appdata://")) {
      // Resolve the appdata resource namespace before selecting its owner.
      let pathPart = src.substring(10);
      // 移除 query string (如果存在)，以便正确读取文件
      const queryIndex = pathPart.indexOf("?");
      if (queryIndex !== -1) {
        pathPart = pathPart.substring(0, queryIndex);
      }
      const relativePath = pathPart.replace(/\\/g, "/");
      // Agent resources use bounded backend reads; other namespaces keep their native adapter.
      const privateAgent = /^agent-manager\/agents\/([^/]+)\/(.+)$/.exec(
        relativePath
      );
      bytes = privateAgent
        ? await readAgentPrivateResource(privateAgent[1], privateAgent[2])
        : await invoke<number[]>("read_app_data_file_binary", { relativePath });
    } else {
      // 处理本地绝对路径（例如 C:\... 或 \\...）
      // 调用通用的二进制文件读取命令
      bytes = await invoke<number[]>("read_file_binary", {
        path: src,
      });
    }

    const uint8Array = new Uint8Array(bytes);
    // Chromium 根据 Blob 类型为另存的图片补全扩展名。
    const mime = inferMimeTypeFromExtension(src.split("?", 1)[0]);
    const blob = new Blob([uint8Array], {
      type: mime.startsWith("image/") ? mime : "",
    });
    const blobUrl = URL.createObjectURL(blob);
    cache.set(src, { blobUrl, refCount: 1 });
    return blobUrl;
  } catch (error) {
    console.error(`[AvatarImageCache] Failed to load asset from ${src}`, error);
    return null;
  }
}

/**
 * 释放 Blob URL，减少引用计数
 * 当计数降至零时，URL 会被撤销并从缓存中移除
 * @param src 用于获取 URL 的 appdata:// 路径
 */
export function releaseBlobUrl(src: string) {
  const entry = cache.get(src);
  if (entry) {
    entry.refCount--;
    if (entry.refCount <= 0) {
      // 不要立即删除，而是设置定时器
      if (entry.timeoutId) clearTimeout(entry.timeoutId);

      entry.timeoutId = setTimeout(() => {
        // 再次检查引用计数（防止在定时器期间又被引用了）
        if (entry.refCount <= 0) {
          URL.revokeObjectURL(entry.blobUrl);
          cache.delete(src);
        }
      }, CACHE_EXPIRATION_MS);
    }
  }
}
