// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { RepositoryOwnerScope } from "../../shared/runtime/repository-owner";
import type {
  CookieProfile,
  FetchResult,
  WebDistilleryConfig,
} from "../../shared/web-distillery/types";
import type { RecipeSnapshot } from "../../shared/web-distillery/recipes";
import type { HtmlExtractionRequest } from "../../shared/web-distillery/extraction";
import {
  distilleryFetchOptions,
  distilleryLocalContent,
  distilleryObject,
  distilleryText,
  type DistilleryFetchOptions,
} from "../../shared/web-distillery/operation";
import {
  getFetchEngine,
  type FetchEngineId,
} from "../../shared/web-distillery/catalog";
import {
  createDeepSeekPage,
  cloudPageUrl,
} from "../../shared/web-distillery/cloud";
import {
  DistilleryError,
  BrowserUpgradeRequired,
} from "../../shared/web-distillery/errors";
import { detectShouldUpgrade } from "../../shared/web-distillery/quality";
import {
  deepSeekSearchText,
  type DeepSeekSearchOptions,
} from "../../llm-apis/adapters/deepseek/tool-protocol";
import type { BackendDistilleryLocal } from "./local";
import type { BackendDistilleryCloud } from "./cloud";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/web-distillery");
export interface DistilleryExecutionContext {
  signal: AbortSignal;
  reportStatus?(message: string): void;
}
export interface DistilleryExecutionPorts {
  readConfig(): Promise<WebDistilleryConfig>;
  recipes: {
    capture(signal: AbortSignal): Promise<{
      match(url: string, content?: string): Promise<RecipeSnapshot | null>;
    }>;
  };
  cookies: {
    match(url: string, id?: string): Promise<{ profile: CookieProfile } | null>;
    touch(id: string): Promise<unknown>;
  };
  local?: Pick<
    BackendDistilleryLocal,
    "fetchRaw" | "captureBrowser" | "extractHtml"
  >;
  cloud: Pick<
    BackendDistilleryCloud,
    "fetchJina" | "fetchDeepSeek" | "searchDeepSeek"
  >;
}
/** One operation owns saved preferences, recipe matching, identity selection and fallback. */
export class BackendDistilleryExecution {
  private lifetime = new AbortController();
  private active = new Set<Promise<unknown>>();
  private archive = new RepositoryOwnerScope(
    () => this.active.size > 0,
    "REPOSITORY_DISTILLERY_ACTIVE",
    "请等待网页请求及身份处理完成，再导入配置"
  );
  withRepositoryRestore<T>(action: () => Promise<T>) {
    return this.archive.restore(action);
  }
  private closing?: Promise<void>;
  constructor(private ports: DistilleryExecutionPorts) {}
  fetchPage(
    value: unknown,
    context: DistilleryExecutionContext,
    allowedEngines?: readonly FetchEngineId[]
  ): Promise<FetchResult> {
    const request = distilleryFetchOptions(value);
    return this.run(context, (config, scope) => {
      const engine =
        request.engine ??
        (allowedEngines && !allowedEngines.includes(config.defaultMode)
          ? allowedEngines[0]
          : config.defaultMode);
      if (allowedEngines && (!engine || !allowedEngines.includes(engine)))
        throw new DistilleryError(
          "ENGINE_NOT_ALLOWED",
          "该智能体未获准使用此网页提取引擎"
        );
      return this.fetch({ ...request, engine }, config, scope);
    });
  }
  private async fetch(
    request: DistilleryFetchOptions,
    config: WebDistilleryConfig,
    scope: DistilleryExecutionContext
  ): Promise<FetchResult> {
    const engineId = request.engine ?? config.defaultMode,
      engine = getFetchEngine(engineId);
    if (!engine)
      throw new DistilleryError("INVALID_ENGINE", "请选择可用的提取引擎");
    const format =
      request.format ??
      ((engine.formats as readonly string[]).includes(config.defaultFormat)
        ? config.defaultFormat
        : engine.formats[0]);
    if (!(engine.formats as readonly string[]).includes(format))
      throw new DistilleryError(
        "UNSUPPORTED_FORMAT",
        `${engine.name} 暂不支持所选输出格式`
      );
    const options = {
      ...request,
      format,
      cleanMode: request.cleanMode ?? config.defaultCleanMode,
      timeout: request.timeout ?? config.network.timeout,
    };
    if (engineId === "jina") {
      scope.reportStatus?.("正在通过 Jina Reader 云端引擎提炼内容...");
      return this.ports.cloud.fetchJina(
        { ...options, engine: request.jinaEngine },
        scope.signal,
        config
      );
    }
    if (engineId === "deepseek") {
      scope.reportStatus?.("正在通过 DeepSeek 获取网页正文...");
      return this.ports.cloud.fetchDeepSeek(options, scope.signal, config);
    }
    const local = this.local();
    const recipes = await this.ports.recipes.capture(scope.signal);
    const preMatched = await recipes.match(options.url);
    const identity = await this.ports.cookies.match(
      options.url,
      options.cookieProfile ?? preMatched?.recipe.cookieProfile
    );
    scope.signal.throwIfAborted();
    const profile = identity?.profile;
    const network = {
      url: options.url,
      timeout: options.timeout,
      headers: options.headers,
      ...(profile
        ? {
            cookies: profile.cookies
              .map((cookie) => `${cookie.name}=${cookie.value}`)
              .join("; "),
          }
        : {}),
    };
    let usedIdentity = false;
    const browser = async () => {
      scope.reportStatus?.("正在加载并渲染目标页面...");
      const recipe = preMatched?.recipe;
      const captured = await local.captureBrowser(
        {
          ...network,
          actions: recipe?.actions,
          scroll: recipe?.scrollConfig ?? {
            maxScrolls: config.network.maxAutoScrolls,
            delay: config.network.scrollDelay,
          },
          waitFor:
            options.waitFor ?? recipe?.waitFor ?? recipe?.extractSelectors?.[0],
          waitTimeout: options.waitTimeout ?? recipe?.waitTimeout,
          localStorage: profile?.localStorage,
        },
        scope.signal
      );
      usedIdentity = !!profile;
      scope.signal.throwIfAborted();
      // A completed browser navigation can still be the verification interstitial.
      if (
        /^(?:just a moment|请稍候|請稍候)[\s.…!！]*$/i.test(
          captured.title.trim()
        ) &&
        /(?:\/cdn-cgi\/challenge-platform\/|_cf_chl_opt|cf-browser-verification)/i.test(
          captured.html
        )
      )
        throw new DistilleryError(
          "VERIFICATION_REQUIRED",
          "网页仍停在站点验证页，请改用可访问的原文来源。"
        );
      const matched =
        (await recipes.match(captured.url, captured.html)) ?? preMatched;
      scope.reportStatus?.("内容抓取成功，正在蒸馏提取...");
      const result = await local.extractHtml(
        this.extraction(
          captured.html,
          captured.url,
          options,
          config,
          matched,
          "smart"
        ),
        scope.signal
      );
      return {
        ...result,
        title: captured.title || result.title,
        domSnapshot: captured.html,
      };
    };
    try {
      if (engineId === "smart") return await browser();
      scope.reportStatus?.("正在通过 HTTP 获取网页内容...");
      const payload = await local.fetchRaw(network, scope.signal);
      usedIdentity = !!profile;
      scope.signal.throwIfAborted();
      const upgrade = detectShouldUpgrade(payload);
      if (upgrade) {
        if (options.allowBrowserFallback === false)
          throw new BrowserUpgradeRequired(upgrade);
        scope.reportStatus?.("页面需要动态渲染，正在切换到本地浏览器...");
        return await browser();
      }
      if (payload.statusCode >= 400)
        throw new DistilleryError(
          "HTTP_ERROR",
          `网页请求失败：HTTP ${payload.statusCode}`,
          payload.statusCode,
          payload.statusCode >= 500
        );
      const matched =
        (await recipes.match(options.url, payload.html)) ?? preMatched;
      scope.reportStatus?.("内容获取成功，正在蒸馏提取...");
      const result = await local.extractHtml(
        this.extraction(
          payload.html,
          options.url,
          options,
          config,
          matched,
          "fast"
        ),
        scope.signal
      );
      return { ...result, domSnapshot: payload.html };
    } finally {
      if (usedIdentity && profile && !scope.signal.aborted) {
        try {
          await this.ports.cookies.touch(profile.id);
        } catch {
          logger.warn("身份使用记录更新失败，请重新加载身份后查看");
        }
      }
    }
  }
  private extraction(
    html: string,
    url: string,
    options: DistilleryFetchOptions,
    config: WebDistilleryConfig,
    matched: RecipeSnapshot | null,
    mode: "fast" | "smart"
  ): HtmlExtractionRequest {
    const recipe = matched?.recipe;
    return {
      html,
      url,
      format: options.format,
      cleanMode: options.cleanMode,
      mode,
      extractSelectors:
        options.extractSelectors ??
        recipe?.extractSelectors ??
        config.extractionRules.include,
      excludeSelectors:
        options.excludeSelectors ??
        recipe?.excludeSelectors ??
        config.extractionRules.exclude,
      ...(recipe
        ? {
            recipe: {
              id: recipe.id,
              name: recipe.name,
              extractSelectors: recipe.extractSelectors,
              excludeSelectors: recipe.excludeSelectors,
              metadataScrapers: recipe.metadataScrapers,
              protectedSelectors: recipe.protectedSelectors,
            },
          }
        : {}),
      ...(matched?.builtin ? { builtinRecipeId: recipe!.id } : {}),
    };
  }
  searchWeb(value: unknown, context: DistilleryExecutionContext) {
    const v = distilleryObject(value, [
      "query",
      "count",
      "originalQuestion",
      "localization",
      "needContent",
      "timeout",
    ]);
    const options: DeepSeekSearchOptions = {
      query: deepSeekSearchText(v.query, "搜索词"),
    };
    if (v.originalQuestion !== undefined)
      options.originalQuestion = deepSeekSearchText(
        v.originalQuestion,
        "原始问题"
      );
    if (v.localization !== undefined)
      options.localization = distilleryText(v.localization, 1024);
    if (v.count !== undefined) {
      if (typeof v.count !== "number")
        throw new DistilleryError(
          "INVALID_COUNT",
          "搜索结果数量应为 1～50 的整数"
        );
      options.count = v.count;
    }
    if (v.needContent !== undefined) {
      if (typeof v.needContent !== "boolean")
        throw new DistilleryError("INVALID_ARGUMENTS", "搜索正文开关参数无效");
      options.needContent = v.needContent;
    }
    if (v.timeout !== undefined) {
      if (
        typeof v.timeout !== "number" ||
        !Number.isSafeInteger(v.timeout) ||
        v.timeout < 1 ||
        v.timeout > 120000
      )
        throw new DistilleryError("INVALID_TIMEOUT", "搜索超时参数无效");
      options.timeout = v.timeout;
    }
    return this.run(context, (config, scope) => {
      scope.reportStatus?.("正在通过 DeepSeek 搜索网页...");
      return this.ports.cloud.searchDeepSeek(options, scope.signal, config);
    });
  }
  fetchSource(
    value: unknown,
    context: DistilleryExecutionContext
  ): Promise<FetchResult> {
    const v = distilleryObject(value, [
      "url",
      "title",
      "content",
      "snippet",
      "summary",
      "siteName",
      "siteIcon",
      "date",
      "rerankScore",
      "authority",
    ]);
    const page = {
      url: cloudPageUrl(distilleryText(v.url)),
      title: distilleryText(v.title),
      content: distilleryText(v.content, 8 * 1024 ** 2),
    };
    return this.run(context, (config, scope) =>
      page.content.trim()
        ? Promise.resolve(createDeepSeekPage(page, config.defaultCleanMode))
        : this.fetch(
            { url: page.url, engine: "deepseek", format: "markdown" },
            config,
            scope
          )
    );
  }
  extractContent(
    value: unknown,
    context: DistilleryExecutionContext
  ): Promise<FetchResult> {
    const { request } = distilleryLocalContent(value);
    return this.run(context, async (config, scope) => {
      const recipes = await this.ports.recipes.capture(scope.signal);
      const matched = await recipes.match(request.url, request.html);
      scope.reportStatus?.("正在处理本地内容...");
      const result = await this.local().extractHtml(
        this.extraction(
          request.html,
          request.url,
          {
            ...request,
            format: request.format ?? config.defaultFormat,
            cleanMode: request.cleanMode ?? config.defaultCleanMode,
          },
          config,
          matched,
          "fast"
        ),
        scope.signal
      );
      return { ...result, domSnapshot: request.html };
    });
  }
  private local() {
    if (!this.ports.local)
      throw new DistilleryError(
        "DISTILLERY_RUNTIME_UNAVAILABLE",
        "网页原生运行库不可用，请重新安装当前版本"
      );
    return this.ports.local;
  }
  private async run<T>(
    context: DistilleryExecutionContext,
    execute: (
      config: WebDistilleryConfig,
      scope: DistilleryExecutionContext
    ) => Promise<T>
  ): Promise<T> {
    this.archive.assertAvailable();
    const signal = AbortSignal.any([
      context.signal,
      this.lifetime.signal,
      AbortSignal.timeout(300000),
    ]);
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.active.size >= 32)
      return Promise.reject(
        new DistilleryError("DISTILLERY_BUSY", "网页任务较多，请稍后重试")
      );
    const task = (async () => {
      const config = structuredClone(await this.ports.readConfig());
      signal.throwIfAborted();
      const result = await execute(config, { ...context, signal });
      signal.throwIfAborted();
      return result;
    })().finally(() => this.active.delete(task));
    this.active.add(task);
    return task;
  }
  shutdown() {
    return (this.closing ??= (async () => {
      this.lifetime.abort(
        new DistilleryError("DISTILLERY_CLOSED", "网页服务已关闭")
      );
      await Promise.allSettled(this.active);
    })());
  }
}
