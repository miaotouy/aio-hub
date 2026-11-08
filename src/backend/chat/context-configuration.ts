// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  applyPluginChatDefaults,
  PluginChatSettingsError,
  type PluginChatSettingsSection,
} from "../../shared/runtime/plugin-chat-settings";
import type { ContextProcessorDescriptor } from "../../tools/llm-chat/types/pipeline";
import fs from "node:fs/promises";
import { ChatPipelineSettingsRepository } from "./pipeline-settings";
import { setTimeout as delay } from "node:timers/promises";
import { applicationPath } from "../../background-runtime/host/application-files";
import { DEFAULT_SETTINGS } from "../../tools/llm-chat/config/defaultSettings";
import { normalizeContinuationSettings } from "../../llm-apis/continuation";
import { isEntityId } from "../../shared/runtime/entity-id";
import { ContextDependencyError } from "../../tools/llm-chat/core/pipeline/errors";
import type { ChatSettings } from "../../tools/llm-chat/types/settings";
import type { STWorldbook } from "../../tools/st-worldbook-manager/types/worldbook";
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export function mergeContextDefaults(
  base: unknown,
  saved: unknown,
  label = "聊天设置"
): unknown {
  if (saved === undefined || saved === null) return structuredClone(base);
  if (
    base !== undefined &&
    base !== null &&
    (Array.isArray(base)
      ? !Array.isArray(saved)
      : typeof saved !== typeof base || (object(base) && !object(saved)))
  )
    throw new ContextDependencyError(label + "格式无效，请重新保存设置");
  if (!object(base) || !object(saved)) return structuredClone(saved);
  const result = Object.create(null) as Record<string, unknown>;
  for (const key of new Set([...Object.keys(base), ...Object.keys(saved)])) {
    if (["__proto__", "constructor", "prototype"].includes(key)) continue;
    result[key] = mergeContextDefaults(base[key], saved[key], label);
  }
  return result;
}
/** Read-only snapshots while the corresponding settings/worldbook editors migrate. */
export class ChatContextConfiguration {
  constructor(private root: string) {}
  async read(
    relative: string,
    signal?: AbortSignal
  ): Promise<Record<string, unknown> | null> {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        const filename = await applicationPath(this.root, relative);
        let handle;
        try {
          handle = await fs.open(filename, "r");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
          throw error;
        }
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > 32 * 1024 * 1024)
            throw new Error("上下文配置文件过大");
          const bytes = Buffer.alloc(stat.size + 1);
          let size = 0;
          while (size < bytes.length) {
            signal?.throwIfAborted();
            const read = await handle.read(
              bytes,
              size,
              bytes.length - size,
              null
            );
            if (!read.bytesRead) break;
            size += read.bytesRead;
          }
          if (size > stat.size) throw new Error("配置读取期间发生变化");
          const value: unknown = JSON.parse(
            new TextDecoder("utf-8", { fatal: true })
              .decode(bytes.subarray(0, size))
              .replace(/^\uFEFF/, "")
          );
          if (!object(value)) throw new Error("上下文配置需为 JSON 对象");
          await applicationPath(this.root, relative);
          signal?.throwIfAborted();
          return value;
        } finally {
          await handle.close();
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof SyntaxError && attempt < 2) {
          await delay(25, undefined, { signal });
          continue;
        }
        throw new ContextDependencyError(
          "上下文配置读取失败，请检查并重新保存：" + relative,
          { cause: error }
        );
      }
    }
  }
  async loadSettings(signal?: AbortSignal) {
    const settings = await this.read("llm-chat/chat-settings.json", signal);
    const merged = mergeContextDefaults(
      DEFAULT_SETTINGS,
      settings ?? {}
    ) as ChatSettings;
    merged.continuation = normalizeContinuationSettings(merged.continuation);
    return merged;
  }
  async load(
    signal?: AbortSignal,
    catalogue: ContextProcessorDescriptor[] = [],
    pluginSettings: Array<{
      pluginId: string;
      sections: PluginChatSettingsSection[];
    }> = []
  ) {
    const [settings, pipeline] = await Promise.all([
      this.loadSettings(signal),
      new ChatPipelineSettingsRepository(this.root, undefined, () => catalogue)
        .read(signal)
        .catch((error) => {
          signal?.throwIfAborted();
          throw new ContextDependencyError(
            error instanceof Error
              ? error.message
              : "上下文管道配置读取失败，请重新加载",
            { cause: error }
          );
        }),
    ]);
    try {
      return {
        settings: applyPluginChatDefaults(settings, pluginSettings),
        pipeline: pipeline.settings,
      };
    } catch (error) {
      if (error instanceof PluginChatSettingsError)
        throw new ContextDependencyError(error.message, { cause: error });
      throw error;
    }
  }
  async worldbooks(
    ids: string[],
    signal?: AbortSignal
  ): Promise<STWorldbook[]> {
    if (!ids.length) return [];
    const current = await this.read(
      "st-worldbook-manager/worldbooks-index.json",
      signal
    );
    const index =
      current ?? (await this.read("llm-chat/worldbooks-index.json", signal));
    const module = current ? "st-worldbook-manager" : "llm-chat";
    const entries = index?.worldbooks;
    if (!Array.isArray(entries))
      throw new ContextDependencyError(
        "世界书索引缺失，请在世界书管理中重新加载"
      );
    const result: STWorldbook[] = [];
    for (const id of new Set(ids)) {
      if (!isEntityId(id))
        throw new ContextDependencyError("世界书标识无效，请检查绑定");
      const metadata = entries.find((item) => object(item) && item.id === id);
      const content = await this.read(
        `${module}/worldbooks/${id}.json`,
        signal
      );
      if (!metadata || !content || !object(content.entries))
        throw new ContextDependencyError(
          "已绑定的世界书无法读取，请检查：" + id
        );
      result.push({
        ...content,
        metadata: {
          ...(object(content.metadata) ? content.metadata : {}),
          name: metadata.name,
          description: metadata.description,
        },
      } as unknown as STWorldbook);
    }
    return result;
  }
}
