// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { TranscriptionSettingsRepository } from "../transcription/settings";
import {
  applyPluginChatDefaults,
  PluginChatSettingsError,
  type PluginChatSettingsSection,
} from "../../shared/runtime/plugin-chat-settings";
import type { ContextProcessorDescriptor } from "../../tools/llm-chat/types/pipeline";
import fs from "node:fs/promises";
import { ChatPipelineSettingsRepository } from "./pipeline-settings";
import { RecallWorkspaceRepository } from "../recall/workspace";
import { ChatSettingsRepository } from "./settings-repository";
import { setTimeout as delay } from "node:timers/promises";
import { applicationPath } from "../../background-runtime/host/application-files";
import { ContextDependencyError } from "../../shared/chat/context-errors";
import {
  WorldbooksRepository,
  WorldbooksError,
} from "../worldbooks/repository";
import type { STWorldbook } from "../../shared/worldbook/types";
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export { mergeContextDefaults } from "../../shared/chat/settings";
/** Saved execution settings and worldbooks are read from their versioned owners. */
export class ChatContextConfiguration {
  constructor(private root: string) {}
  async read(
    relative: string,
    signal?: AbortSignal
  ): Promise<Record<string, unknown> | null> {
    if (relative === "transcription/config.json") {
      const repository = new TranscriptionSettingsRepository(this.root);
      try {
        return { ...(await repository.read(signal)).config };
      } finally {
        await repository.shutdown();
      }
    }
    if (relative === "knowledge/workspace.json") {
      const repository = new RecallWorkspaceRepository(this.root);
      try {
        return { config: (await repository.read(signal)).config };
      } finally {
        await repository.shutdown();
      }
    }
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        const filename = applicationPath(this.root, relative);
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
    try {
      return (await new ChatSettingsRepository(this.root).read(signal))
        .settings;
    } catch (error) {
      signal?.throwIfAborted();
      throw new ContextDependencyError("聊天设置读取失败，请检查并重新加载", {
        cause: error,
      });
    }
  }

  async load(
    signal?: AbortSignal,
    catalogue: ContextProcessorDescriptor[] = [],
    pluginSettings: Array<{
      pluginId: string;
      sections: PluginChatSettingsSection[];
    }> = []
  ) {
    const reads = [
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
    ] as const;
    const [settings, pipeline] = await Promise.all(reads).catch(
      async (error) => {
        await Promise.allSettled(reads);
        throw error;
      }
    );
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
    const repository = new WorldbooksRepository(this.root);
    try {
      return await repository.readMany(ids, signal);
    } catch (error) {
      signal?.throwIfAborted();
      throw new ContextDependencyError(
        error instanceof WorldbooksError
          ? error.message
          : "世界书读取失败，请检查并重新加载",
        { cause: error }
      );
    } finally {
      await repository.shutdown();
    }
  }
}
