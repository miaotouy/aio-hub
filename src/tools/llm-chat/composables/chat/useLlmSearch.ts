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
 * useLlmSearch - LLM 聊天数据搜索组合式函数
 * 消费后台保存态搜索的渐进结果与最终快照，按请求身份隔离取消。
 */

import { ref, computed, unref, getCurrentScope, onScopeDispose } from "vue";
import { listen } from "@/platform/native/events";
import { backendChatSearchClient } from "@/services/backend-chat-search-client";
import {
  CHAT_SEARCH_EVENT,
  type ChatSearchEvent,
  type ChatSearchPayload,
  type ChatSearchMatch,
  type ChatSearchResult,
  type ChatSearchMatchMode,
} from "@/shared/runtime/chat-search";
import { useDebounceFn } from "@vueuse/core";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useChatSettings } from "../../composables/settings/useChatSettings";

const logger = createModuleLogger("llm-chat/useLlmSearch");
const errorHandler = createModuleErrorHandler("llm-chat/useLlmSearch");

// --- 类型定义 ---

export type MatchDetail = ChatSearchMatch;
export type SearchResult = ChatSearchResult;
export type SearchMatchMode = ChatSearchMatchMode;
export interface HighlightPart {
  text: string;
  isMatch: boolean;
}

/** 搜索选项 */
export interface SearchOptions {
  /** 最大结果数量，默认 500 */
  limit?: number;
  /** 搜索范围：'agent' | 'session' | 'all' (默认) */
  scope?: "agent" | "session" | "all";
  /** 匹配模式：'exact' 整体匹配 | 'and' 全部包含 | 'or' 任一包含，默认 'exact' */
  matchMode?: SearchMatchMode;
  /** 防抖延迟（毫秒），默认 300 */
  debounceMs?: number;
  /** loading 显示延迟（毫秒）。用于避免短时间搜索时的闪烁 */
  loadingDelayMs?: number;
}

// --- 组合式函数 ---

/**
 * LLM 聊天数据搜索
 *
 * @param options 搜索选项
 * @returns 搜索状态和方法
 */
export function useLlmSearch(options: SearchOptions = {}) {
  const { settings } = useChatSettings();
  const {
    limit,
    scope = "all",
    matchMode: initialMatchMode = "exact",
    debounceMs = 300,
    loadingDelayMs = 300,
  } = options;

  const resolvedLimit = computed(
    () => limit ?? unref(settings).uiPreferences.searchResultLimit
  );

  // 搜索匹配模式（响应式，可由 UI 动态切换）
  const matchMode = ref<SearchMatchMode>(initialMatchMode);

  // 搜索状态
  const isSearching = ref(false); // 内部状态：是否正在搜索
  const showLoadingIndicator = ref(false); // 外部状态：是否显示 loading（带延迟）
  const searchResults = ref<SearchResult[]>([]);
  const searchError = ref<string | null>(null);
  const lastQuery = ref("");

  // 搜索进度
  const filesScanned = ref(0);
  const filesMatched = ref(0);

  // loading 延迟计时器
  let loadingDelayTimer: ReturnType<typeof setTimeout> | null = null;
  let activeSearchRunId = 0;
  let queuedSearchVersion = 0;
  let pendingCancelSearch: Promise<void> | null = null;
  let activeRequest: {
    id: string;
    started: boolean;
    canceled: boolean;
  } | null = null;

  // 按类型分组的结果
  const agentResults = computed(() =>
    searchResults.value.filter((r) => r.kind === "agent")
  );
  const sessionResults = computed(() =>
    searchResults.value.filter((r) => r.kind === "session")
  );

  /**
   * 清除 loading 延迟计时器
   */
  const clearLoadingTimer = () => {
    if (loadingDelayTimer) {
      clearTimeout(loadingDelayTimer);
      loadingDelayTimer = null;
    }
  };

  /**
   * 开始 loading 延迟计时
   */
  const startLoadingTimer = () => {
    clearLoadingTimer();
    loadingDelayTimer = setTimeout(() => {
      // 只有当仍在搜索时才显示 loading
      if (isSearching.value) {
        showLoadingIndicator.value = true;
      }
    }, loadingDelayMs);
  };

  /**
   * 取消当前搜索
   */
  const cancelSearch = async () => {
    try {
      const request = activeRequest;
      if (!request) return;
      request.canceled = true;
      if (request.started) await backendChatSearchClient.cancel(request.id);
    } catch (e) {
      // 取消命令失败通常无需处理
      logger.debug("取消搜索命令失败", { error: e });
    }
  };

  /**
   * 请求取消当前搜索，并复用尚未完成的取消请求，避免旧取消命令晚于新搜索抵达后端。
   */
  const requestCancelSearch = () => {
    if (!pendingCancelSearch) {
      pendingCancelSearch = cancelSearch().finally(() => {
        pendingCancelSearch = null;
      });
    }
    return pendingCancelSearch;
  };

  /**
   * 执行流式搜索（内部方法）
   */
  const executeSearchStream = async (query: string): Promise<void> => {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) {
      return;
    }

    const searchRunId = ++activeSearchRunId;

    // 清空旧结果
    searchResults.value = [];
    filesScanned.value = 0;
    filesMatched.value = 0;

    const request = {
      id: crypto.randomUUID(),
      started: false,
      canceled: false,
    };
    activeRequest = request;
    const receive = (payload: ChatSearchPayload) => {
      if (searchRunId !== activeSearchRunId || request.canceled) {
        return;
      }

      if (payload.type === "progress") {
        filesScanned.value = payload.data.filesScanned;
        filesMatched.value = payload.data.filesMatched;
      } else if (payload.type === "resultBatch") {
        // 合并并动态排序
        const merged = [...searchResults.value, ...payload.data];
        merged.sort((a, b) => {
          const countDiff = b.matches.length - a.matches.length;
          if (countDiff !== 0) return countDiff;
          return (b.updatedAt || "").localeCompare(a.updatedAt || "");
        });
        searchResults.value = merged;
      } else if (payload.type === "done") {
        isSearching.value = false;
        showLoadingIndicator.value = false;
        clearLoadingTimer();
        logger.debug("流式搜索完成", {
          query: trimmedQuery,
          scope,
          durationMs: payload.data.durationMs,
          resultCount: searchResults.value.length,
        });
      }
    };

    let stop: (() => void) | undefined;
    try {
      if (pendingCancelSearch) {
        await pendingCancelSearch;
      }

      if (searchRunId !== activeSearchRunId) {
        return;
      }

      stop = await listen<ChatSearchEvent>(CHAT_SEARCH_EVENT, ({ payload }) => {
        if (payload.requestId === request.id) receive(payload.payload);
      });
      if (request.canceled || searchRunId !== activeSearchRunId) return;
      request.started = true;
      const outcome = await backendChatSearchClient.search({
        requestId: request.id,
        query: trimmedQuery,
        limit: resolvedLimit.value,
        scope,
        matchMode: matchMode.value,
      });
      if (searchRunId === activeSearchRunId && !request.canceled) {
        searchResults.value = [...outcome.results].sort(
          (a, b) =>
            b.matches.length - a.matches.length ||
            (b.updatedAt || "").localeCompare(a.updatedAt || "")
        );
        filesScanned.value = outcome.filesScanned;
        filesMatched.value = outcome.filesMatched;
        if (outcome.truncated)
          searchError.value = "搜索结果较多，请缩小范围后重试";
      }
    } catch (error) {
      if (searchRunId !== activeSearchRunId) {
        return;
      }
      isSearching.value = false;
      showLoadingIndicator.value = false;
      clearLoadingTimer();
      if (!request.canceled) {
        searchError.value = error instanceof Error ? error.message : "搜索失败";
        errorHandler.error(error, "流式搜索失败");
      }
    } finally {
      stop?.();
      if (activeRequest === request) activeRequest = null;
      if (searchRunId === activeSearchRunId) {
        isSearching.value = false;
        showLoadingIndicator.value = false;
        clearLoadingTimer();
      }
    }
  };

  /**
   * 搜索（带防抖）
   */
  const debouncedSearch = useDebounceFn(
    async (query: string, version: number) => {
      if (version !== queuedSearchVersion) return;
      const trimmedQuery = query.trim();
      lastQuery.value = trimmedQuery;

      if (!trimmedQuery) {
        activeSearchRunId++;
        requestCancelSearch();
        searchResults.value = [];
        searchError.value = null;
        isSearching.value = false;
        showLoadingIndicator.value = false;
        clearLoadingTimer();
        return;
      }

      if (isSearching.value) {
        await requestCancelSearch();
      }
      if (version !== queuedSearchVersion) return;

      isSearching.value = true;
      searchError.value = null;
      // 启动 loading 延迟计时器
      startLoadingTimer();

      try {
        await executeSearchStream(trimmedQuery);
      } catch (error) {
        searchError.value = error instanceof Error ? error.message : "搜索失败";
      }
    },
    debounceMs
  );

  /**
   * 触发搜索
   */
  const search = (query: string) => {
    const version = ++queuedSearchVersion;
    // 如果查询为空，立即清空结果
    if (!query.trim()) {
      activeSearchRunId++;
      requestCancelSearch();
      searchResults.value = [];
      searchError.value = null;
      isSearching.value = false;
      showLoadingIndicator.value = false;
      lastQuery.value = "";
      clearLoadingTimer();
      return;
    }

    activeSearchRunId++;

    // 取消上一次未完成的搜索
    if (isSearching.value) {
      requestCancelSearch();
    }

    // 标记内部搜索状态，但不立即显示 loading（由延迟计时器控制）
    isSearching.value = true;
    debouncedSearch(query, version);
  };

  /**
   * 立即执行搜索（不防抖）
   */
  const searchImmediate = async (query: string) => {
    const version = ++queuedSearchVersion;
    const trimmedQuery = query.trim();
    lastQuery.value = trimmedQuery;

    if (!trimmedQuery) {
      activeSearchRunId++;
      requestCancelSearch();
      searchResults.value = [];
      searchError.value = null;
      isSearching.value = false;
      showLoadingIndicator.value = false;
      filesScanned.value = 0;
      filesMatched.value = 0;
      clearLoadingTimer();
      return [];
    }

    // 取消上一次未完成的搜索
    if (isSearching.value) {
      await requestCancelSearch();
    }
    if (version !== queuedSearchVersion) return [];

    isSearching.value = true;
    searchError.value = null;
    // 立即搜索也使用延迟显示 loading
    startLoadingTimer();

    try {
      await executeSearchStream(trimmedQuery);
      return searchResults.value;
    } catch (error) {
      searchError.value = error instanceof Error ? error.message : "搜索失败";
      return [];
    }
  };

  /**
   * 清空搜索结果
   */
  const clearSearch = () => {
    queuedSearchVersion++;
    activeSearchRunId++;
    requestCancelSearch();
    searchResults.value = [];
    searchError.value = null;
    lastQuery.value = "";
    isSearching.value = false;
    showLoadingIndicator.value = false;
    filesScanned.value = 0;
    filesMatched.value = 0;
    clearLoadingTimer();
  };

  /**
   * 获取字段的友好名称
   */
  const getFieldLabel = (field: MatchDetail["field"]): string => {
    const labels: Record<MatchDetail["field"], string> = {
      name: "名称",
      displayName: "显示名称",
      description: "描述",
      presetMessage: "预设消息",
      presetMessageName: "预设消息名称",
      content: "消息内容",
      reasoningContent: "推理内容",
    };
    return labels[field] || field;
  };

  /**
   * 获取角色的友好名称
   */
  const getRoleLabel = (role?: string): string => {
    if (!role) return "";
    const labels: Record<string, string> = {
      user: "用户",
      assistant: "助手",
      system: "系统",
    };
    return labels[role] || role;
  };

  /**
   * 格式化搜索结果的上下文，进行智能截断和高亮标记
   * @param match 匹配详情
   * @param maxChars 最大显示字符数
   */
  const formatMatchContext = (
    match: MatchDetail,
    maxChars: number = 40
  ): HighlightPart[] => {
    const { context, match_offsets } = match;
    if (!match_offsets || match_offsets.length === 0) {
      return [{ text: context, isMatch: false }];
    }

    // 1. 确定"窗口"。以第一个匹配项为准
    const firstMatch = match_offsets[0];
    const matchStart = firstMatch[0];
    const matchEnd = firstMatch[1];
    const matchLen = matchEnd - matchStart;

    // 2. 计算截断范围
    // 侧边栏空间有限，前缀预留少一点，让高亮更靠前 (约 1/4 处)
    const prefixChars = Math.max(0, Math.floor(maxChars * 0.25));
    const suffixChars = Math.max(0, maxChars - matchLen - prefixChars);

    let startIdx = 0;
    let endIdx = context.length;
    let prefix = "";
    let suffix = "";

    // 向前截断
    if (matchStart > prefixChars) {
      startIdx = matchStart - prefixChars;
      prefix = "...";
    }

    // 向后截断
    if (context.length - matchEnd > suffixChars) {
      endIdx = matchEnd + suffixChars;
      suffix = "...";
    }

    const parts: HighlightPart[] = [];

    // 添加前缀
    if (prefix) {
      parts.push({ text: prefix, isMatch: false });
    }

    // 3. 在窗口内拆分高亮部分

    let lastPos = startIdx;

    // 过滤出在窗口内的偏移量
    const relevantOffsets = match_offsets
      .filter(([s, e]) => !(e <= startIdx || s >= endIdx))
      .map(([s, e]) => [Math.max(s, startIdx), Math.min(e, endIdx)]);

    for (const [s, e] of relevantOffsets) {
      if (s > lastPos) {
        parts.push({ text: context.substring(lastPos, s), isMatch: false });
      }
      parts.push({ text: context.substring(s, e), isMatch: true });
      lastPos = e;
    }

    if (lastPos < endIdx) {
      parts.push({ text: context.substring(lastPos, endIdx), isMatch: false });
    }

    // 添加后缀
    if (suffix) {
      parts.push({ text: suffix, isMatch: false });
    }

    return parts;
  };

  if (getCurrentScope()) onScopeDispose(clearSearch);

  return {
    // 状态
    isSearching, // 内部搜索状态（用于逻辑判断）
    showLoadingIndicator, // 外部显示状态（用于 UI 显示，带延迟）
    searchResults,
    searchError,
    lastQuery,
    matchMode, // 搜索匹配模式（可读写）
    agentResults,
    sessionResults,
    filesScanned, // 已扫描文件数
    filesMatched, // 已匹配文件数

    // 方法
    search,
    searchImmediate,
    clearSearch,
    cancelSearch,

    // 辅助方法
    getFieldLabel,
    getRoleLabel,
    formatMatchContext,
  };
}

// 导出类型
export type UseLlmSearchReturn = ReturnType<typeof useLlmSearch>;
