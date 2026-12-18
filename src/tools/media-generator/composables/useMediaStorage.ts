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

/**
 * Media Generator 会话持久化存储
 * 参考 llm-chat 的分离式存储方案
 */

import {
  normalizeMessageNodeContent,
  visitSessionMessageNodes,
} from "../../../shared/chat/content";
import {
  exists,
  readTextFile,
  writeTextFile,
  remove,
} from "@/platform/native/fs";
import { join } from "@/platform/native/path";
import { getAppConfigDir } from "@/utils/appPath";
import { createConfigManager } from "@/utils/configManager";
import { debounce } from "lodash-es";
import type {
  GenerationSession,
  GenerationSessionDetail,
  MediaSessionsIndex,
  MediaSessionIndexItem,
  MediaGeneratorSettings,
  MediaTask,
  MediaGenerationConfig,
} from "../types";
import { DEFAULT_MEDIA_GENERATOR_SETTINGS } from "../config";
import {
  MEDIA_SETTINGS_FILE,
  MEDIA_SETTINGS_MODULE,
  normalizeMediaConcurrency,
} from "../../../shared/runtime/media-concurrency";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const logger = createModuleLogger("media-generator/storage");
const errorHandler = createModuleErrorHandler("media-generator/storage");

const MODULE_NAME = MEDIA_SETTINGS_MODULE;
const SESSIONS_SUBDIR = "sessions";
const INDEX_VERSION = "1.0.0";

/**
 * 创建默认索引配置
 */
function createDefaultIndex(): MediaSessionsIndex {
  return {
    version: INDEX_VERSION,
    currentSessionId: null,
    sessions: [],
  };
}

/**
 * 索引文件管理器
 */
const indexManager = createConfigManager<MediaSessionsIndex>({
  moduleName: MODULE_NAME,
  fileName: "sessions-index.json",
  atomicSave: true,
  version: INDEX_VERSION,
  createDefault: createDefaultIndex,
});

/**
 * 任务列表管理器
 */
interface TasksData {
  tasks: MediaTask[];
  version?: string;
}

const tasksManager = createConfigManager<TasksData>({
  moduleName: MODULE_NAME,
  fileName: "tasks.json",
  version: "1.0.0",
  createDefault: () => ({ tasks: [] }),
});

/**
 * 设置文件管理器
 */
const settingsManager = createConfigManager<MediaGeneratorSettings>({
  moduleName: MODULE_NAME,
  fileName: MEDIA_SETTINGS_FILE,
  version: "1.0.0",
  createDefault: () => DEFAULT_MEDIA_GENERATOR_SETTINGS,
});

/**
 * 媒体生成全局配置管理器
 */
const generationConfigManager = createConfigManager<MediaGenerationConfig>({
  moduleName: MODULE_NAME,
  fileName: "generation-config.json",
  version: "1.0.0",
  createDefault: () => ({
    activeType: "image",
    includeContext: false,
    types: {} as any, // 留空，加载时由 sessionManager.normalizeGenerationConfig 自动填充默认值
  }),
});

/**
 * 媒体生成器存储 Composable
 */
export function useMediaStorage() {
  // Keep compact fingerprints rather than another copy of every loaded session.
  const savedHashes = new Map<string, string>();
  async function rememberContent(
    path: string,
    content: string
  ): Promise<string> {
    const { calculateHash } = await import("@/utils/hash");
    const hash = await calculateHash(content);
    savedHashes.delete(path);
    savedHashes.set(path, hash);
    if (savedHashes.size > 128)
      savedHashes.delete(savedHashes.keys().next().value!);
    return hash;
  }
  /**
   * 获取会话文件路径
   */
  async function getSessionPath(sessionId: string): Promise<string> {
    const appDir = await getAppConfigDir();
    const moduleDir = await join(appDir, MODULE_NAME);
    const sessionsDir = await join(moduleDir, SESSIONS_SUBDIR);
    return join(sessionsDir, `${sessionId}.json`);
  }

  /**
   * 确保 sessions 子目录存在
   */
  async function ensureSessionsDir(): Promise<void> {
    const appDir = await getAppConfigDir();
    const moduleDir = await join(appDir, MODULE_NAME);
    const sessionsDir = await join(moduleDir, SESSIONS_SUBDIR);

    if (!(await exists(sessionsDir))) {
      const { mkdir } = await import("@/platform/native/fs");
      await mkdir(sessionsDir, { recursive: true });
      logger.debug("创建 sessions 目录", { sessionsDir });
    }
  }

  /**
   * 加载会话索引
   */
  async function loadIndex(): Promise<MediaSessionsIndex> {
    return await indexManager.load({ throwOnError: true });
  }

  /**
   * 保存会话索引
   */
  async function saveIndex(index: MediaSessionsIndex): Promise<void> {
    await indexManager.save(index);
  }

  /**
   * 加载单个会话完整数据
   */
  async function loadSession(
    sessionId: string
  ): Promise<GenerationSession | null> {
    try {
      const sessionPath = await getSessionPath(sessionId);
      const sessionExists = await exists(sessionPath);

      if (!sessionExists) {
        logger.warn("会话文件不存在", { sessionId });
        return null;
      }

      const content = await readTextFile(sessionPath);
      const session: GenerationSession = JSON.parse(content);
      await rememberContent(sessionPath, content);
      visitSessionMessageNodes(session, normalizeMessageNodeContent);
      session.messages?.forEach(normalizeMessageNodeContent);
      return session;
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "加载生成会话失败",
        showToUser: false,
        context: { sessionId },
      });
      return null;
    }
  }

  /**
   * 加载单个会话详情（重型数据）
   */
  async function loadSessionDetail(
    sessionId: string
  ): Promise<GenerationSessionDetail | null> {
    const fullSession = await loadSession(sessionId);
    if (!fullSession) return null;

    return {
      id: fullSession.id,
      type: fullSession.type,
      generationConfig: fullSession.generationConfig,
      nodes: fullSession.nodes,
      rootNodeId: fullSession.rootNodeId,
      activeLeafId: fullSession.activeLeafId,
      updatedAt: fullSession.updatedAt,
      inputPrompt: fullSession.inputPrompt,
      sheetDraft: fullSession.sheetDraft,
      inputAttachments: fullSession.inputAttachments,
      history: fullSession.history,
      historyIndex: fullSession.historyIndex,
    };
  }

  /**
   * 保存单个会话（仅在内容变化时写入）
   */
  async function saveSession(
    session: GenerationSession,
    forceWrite: boolean = false
  ): Promise<void> {
    try {
      await indexManager.ensureModuleDir();
      await ensureSessionsDir();
      const sessionPath = await getSessionPath(session.id);

      const newContent = JSON.stringify(session, null, 2);
      const { calculateHash } = await import("@/utils/hash");
      const hash = await calculateHash(newContent);
      if (
        !forceWrite &&
        savedHashes.get(sessionPath) === hash &&
        (await exists(sessionPath))
      )
        return;
      await writeTextFile(sessionPath, newContent);
      savedHashes.delete(sessionPath);
      savedHashes.set(sessionPath, hash);
      if (savedHashes.size > 128)
        savedHashes.delete(savedHashes.keys().next().value!);

      logger.debug("生成会话保存成功", {
        sessionId: session.id,
        nodeCount: Object.keys(session.nodes || {}).length,
      });
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "保存生成会话失败",
        showToUser: false,
        context: { sessionId: session.id },
      });
      throw error;
    }
  }

  /**
   * 从会话创建索引项
   */
  function createIndexItem(session: GenerationSession): MediaSessionIndexItem {
    // 统计媒体任务数
    const taskCount = Object.values(session.nodes || {}).filter(
      (n) => n.metadata?.isMediaTask
    ).length;

    return {
      id: session.id,
      name: session.name,
      updatedAt: session.updatedAt,
      createdAt: session.createdAt,
      taskCount: Math.max(0, taskCount),
    };
  }
  /**
   * 扫描 sessions 目录，获取所有会话文件的 ID
   */
  async function scanSessionDirectory(): Promise<string[]> {
    try {
      const { readDir } = await import("@/platform/native/fs");
      const appDir = await getAppConfigDir();
      const moduleDir = await join(appDir, MODULE_NAME);
      const sessionsDir = await join(moduleDir, SESSIONS_SUBDIR);

      if (!(await exists(sessionsDir))) return [];

      const entries = await readDir(sessionsDir);
      return entries
        .filter((entry) => entry.name?.endsWith(".json"))
        .map((entry) => entry.name!.replace(".json", ""));
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "扫描会话目录失败",
        showToUser: false,
      });
      throw error;
    }
  }

  /**
   * 同步索引：确保物理文件与索引项一致
   */
  async function syncIndex(
    index: MediaSessionsIndex
  ): Promise<MediaSessionIndexItem[]> {
    const fileIds = await scanSessionDirectory();
    const fileIdSet = new Set(fileIds);
    const indexMap = new Map(index.sessions.map((item) => [item.id, item]));

    // 找出新增文件并加载元数据
    const newItems: MediaSessionIndexItem[] = [];
    for (const id of fileIds) {
      if (!indexMap.has(id)) {
        const session = await loadSession(id);
        if (session) newItems.push(createIndexItem(session));
      }
    }

    // 过滤掉已删除文件
    const validItems = index.sessions.filter((item) => fileIdSet.has(item.id));
    return [...validItems, ...newItems];
  }

  /**
   * 加载会话索引（轻量级）
   */
  async function loadSessionsIndex(): Promise<{
    sessions: MediaSessionIndexItem[];
    currentSessionId: string | null;
  }> {
    try {
      let index = await loadIndex();
      // 同步索引
      let syncedItems: MediaSessionIndexItem[];
      try {
        syncedItems = await syncIndex(index);
      } catch {
        // 扫描失败时继续展示已接受的索引，等待下一次重试。
        return {
          sessions: index.sessions,
          currentSessionId: index.currentSessionId,
        };
      }

      // 如果索引有变动，保存更新
      if (
        syncedItems.length !== index.sessions.length ||
        !syncedItems.every((item, i) => item.id === index.sessions[i]?.id)
      ) {
        index.sessions = syncedItems;
        await saveIndex(index);
      }

      return {
        sessions: syncedItems,
        currentSessionId: index.currentSessionId,
      };
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "加载生成会话索引失败",
        showToUser: false,
      });
      return { sessions: [], currentSessionId: null };
    }
  }

  /**
   * 加载所有会话（全量加载，标记为重型操作）
   * @deprecated 请优先使用 loadSessionsIndex + loadSessionDetail 组合
   */
  async function loadSessionsAll(): Promise<{
    sessions: GenerationSession[];
    currentSessionId: string | null;
  }> {
    try {
      const { sessions: indexItems, currentSessionId } =
        await loadSessionsIndex();

      // 并行加载所有会话完整数据
      const sessionResults = await Promise.all(
        indexItems.map((item) => loadSession(item.id))
      );
      const sessions = sessionResults.filter(
        (s): s is GenerationSession => s !== null
      );

      return {
        sessions,
        currentSessionId,
      };
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "全量加载生成会话失败",
        showToUser: false,
      });
      return { sessions: [], currentSessionId: null };
    }
  }

  /**
   * 加载所有会话（兼容旧接口）
   */
  async function loadSessions(): Promise<{
    sessions: GenerationSession[];
    currentSessionId: string | null;
  }> {
    return await loadSessionsAll();
  }

  /**
   * 持久化单个会话并更新索引
   */
  async function persistSession(
    session: GenerationSession,
    currentSessionId: string | null
  ): Promise<void> {
    try {
      await saveSession(session);

      const index = await loadIndex();
      index.currentSessionId = currentSessionId;

      const sessionIndex = index.sessions.findIndex((s) => s.id === session.id);
      const newIndexItem = createIndexItem(session);

      if (sessionIndex >= 0) {
        index.sessions[sessionIndex] = newIndexItem;
      } else {
        index.sessions.push(newIndexItem);
      }

      await saveIndex(index);
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "持久化生成会话失败",
        showToUser: false,
        context: { sessionId: session.id },
      });
      throw error;
    }
  }

  /**
   * 删除会话
   */
  async function deleteSession(sessionId: string): Promise<void> {
    try {
      const sessionPath = await getSessionPath(sessionId);
      if (await exists(sessionPath)) {
        await remove(sessionPath);
      }
      savedHashes.delete(sessionPath);

      const index = await loadIndex();
      index.sessions = index.sessions.filter((item) => item.id !== sessionId);

      if (index.currentSessionId === sessionId) {
        index.currentSessionId = index.sessions[0]?.id || null;
      }

      await saveIndex(index);
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "删除生成会话失败",
        showToUser: false,
        context: { sessionId },
      });
      throw error;
    }
  }

  /**
   * 内部防抖保存会话
   */
  const debouncedPersist = debounce(
    async (session: GenerationSession, currentSessionId: string | null) => {
      try {
        await persistSession(session, currentSessionId);
      } catch (error) {
        logger.error("防抖保存会话失败", error);
      }
    },
    2000
  );

  /**
   * 加载全局设置
   */
  async function loadSettings(): Promise<MediaGeneratorSettings> {
    const settings = await settingsManager.load();
    return {
      ...settings,
      maxConcurrentTasks: normalizeMediaConcurrency(
        settings.maxConcurrentTasks
      ),
    };
  }

  /**
   * 保存全局设置
   */
  async function saveSettings(settings: MediaGeneratorSettings): Promise<void> {
    await settingsManager.save(settings);
  }

  /**
   * 加载全局任务列表
   */
  async function loadTasks(): Promise<MediaTask[]> {
    const data = await tasksManager.load();
    return data.tasks || [];
  }

  /**
   * 保存全局任务列表
   */
  async function saveTasks(tasks: MediaTask[]): Promise<void> {
    await tasksManager.save({ tasks });
  }

  /**
   * 防抖保存任务列表
   */
  const saveTasksDebounced = (tasks: MediaTask[]) => {
    tasksManager.saveDebounced({ tasks });
  };

  /**
   * 仅更新当前活跃会话 ID
   */
  async function updateCurrentSessionId(
    sessionId: string | null
  ): Promise<void> {
    try {
      const index = await loadIndex();
      if (index.currentSessionId === sessionId) return;

      index.currentSessionId = sessionId;
      await saveIndex(index);
      logger.debug("当前活跃会话 ID 已更新", { sessionId });
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "更新当前会话 ID 失败",
        showToUser: false,
        context: { sessionId },
      });
    }
  }

  return {
    loadSessions,
    loadSessionsIndex,
    loadSessionsAll,
    persistSession,
    persistSessionDebounced: debouncedPersist,
    saveSessionDebounced: indexManager.saveDebounced.bind(indexManager),
    deleteSession,
    loadSession,
    loadSessionDetail,
    saveSession,
    loadSettings,
    saveSettings,
    saveSettingsDebounced: settingsManager.saveDebounced.bind(settingsManager),
    loadGenerationConfig: async () => {
      return await generationConfigManager.load();
    },
    saveGenerationConfig: async (config: MediaGenerationConfig) => {
      await generationConfigManager.save(config);
    },
    saveGenerationConfigDebounced: (config: MediaGenerationConfig) => {
      generationConfigManager.saveDebounced(config);
    },
    loadTasks,
    saveTasks,
    saveTasksDebounced,
    updateCurrentSessionId,
  };
}
