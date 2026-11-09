import { distilleryToolMethods } from "@/shared/web-distillery/tool-methods";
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
import type {
  ToolRegistry,
  ServiceMetadata,
  ToolContext,
} from "@/services/types";
import { parseAgentBoolean } from "@/utils/agentArgs";
import type { QuickFetchOptions } from "./types";
import { quickFetch, smartExtract, jinaFetch } from "./actions";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  fetchPage as fetchPageService,
  searchWeb as searchWebService,
} from "./service";
import type { FetchEngineId } from "./core/engines/catalog";
import { formatFetchResult, formatSearchResults } from "./formatters";

const errorHandler = createModuleErrorHandler("web-distillery/registry");

export default class WebDistilleryRegistry implements ToolRegistry {
  public readonly id = "web-distillery";
  public readonly runMode = "any";
  public readonly name = "网页蒸馏室";
  public readonly description =
    "高纯度网页内容提取方案，支持从快速 HTTP 获取到交互式浏览器爬取。";

  /**
   * 快速获取网页内容（Agent Facade）
   */
  public async quickFetch(
    args: Record<string, unknown>,
    context?: ToolContext
  ): Promise<string> {
    const result = await quickFetch(
      {
        url: String(args.url || ""),
        format: args.format as QuickFetchOptions["format"],
        cleanMode: parseAgentBoolean(args.cleanMode),
      },
      context
    );
    if (!result) return "错误: 网页内容获取失败。";
    return formatFetchResult(result);
  }

  public async smartExtract(
    args: Record<string, unknown>,
    context?: ToolContext
  ): Promise<string> {
    const result = await smartExtract(
      {
        url: String(args.url || ""),
        format: args.format as QuickFetchOptions["format"],
        waitFor: args.waitFor ? String(args.waitFor) : undefined,
        cleanMode: parseAgentBoolean(args.cleanMode),
      },
      context
    );
    if (!result)
      return "错误: 智能提取失败。目标页面可能需要更长加载时间或需要授权。建议尝试打开交互式 UI 处理。";
    return formatFetchResult(result);
  }

  /**
   * Jina 云端网页提炼（Agent Facade）
   */
  public async jinaFetch(
    args: Record<string, unknown>,
    context?: ToolContext
  ): Promise<string> {
    const result = await jinaFetch(
      {
        url: String(args.url || ""),
        format: args.format as QuickFetchOptions["format"],
        cleanMode: parseAgentBoolean(args.cleanMode),
      },
      context
    );
    if (!result) return "错误: Jina Reader 提炼失败。";
    return formatFetchResult(result);
  }

  /** 统一入口保留具体的连接、限流和参数错误。 */
  public async fetchPage(
    args: Record<string, unknown>,
    context?: ToolContext
  ): Promise<string> {
    try {
      const page = await fetchPageService(
        {
          url: String(args.url || ""),
          engine: args.engine as FetchEngineId | undefined,
          format: args.format as QuickFetchOptions["format"],
          cleanMode: parseAgentBoolean(args.cleanMode),
          allowBrowserFallback: parseAgentBoolean(args.allowBrowserFallback),
        },
        context
      );
      return formatFetchResult(page);
    } catch (error) {
      errorHandler.handle(error, { showToUser: false });
      return `错误: ${error instanceof Error ? error.message : "网页提取失败"}`;
    }
  }

  public async searchWeb(
    args: Record<string, unknown>,
    context?: ToolContext
  ): Promise<string> {
    try {
      const response = await searchWebService(
        {
          query: String(args.query || ""),
          count: args.count === undefined ? undefined : Number(args.count),
          needContent: parseAgentBoolean(args.needContent),
          originalQuestion:
            args.originalQuestion == null
              ? undefined
              : String(args.originalQuestion),
          localization:
            args.localization == null ? undefined : String(args.localization),
        },
        context
      );
      return formatSearchResults(response.results);
    } catch (error) {
      errorHandler.handle(error, { showToUser: false });
      return `错误: ${error instanceof Error ? error.message : "网页搜索失败"}`;
    }
  }

  public getMetadata(): ServiceMetadata {
    return {
      methods: structuredClone(distilleryToolMethods),
    };
  }
}
