// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { RepositoryOwnerScope } from "../../shared/runtime/repository-owner";
import os from "node:os";
import { version } from "../../../package.json";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import type { DeepSeekSearchOptions } from "../../llm-apis/adapters/deepseek/tool-protocol";
import type {
  JinaFetchOptions,
  WebDistilleryConfig,
} from "../../shared/web-distillery/types";
import {
  cloudPageUrl,
  jinaRequest,
  createJinaPage,
  createDeepSeekPage,
} from "../../shared/web-distillery/cloud";
import { DistilleryError } from "../../shared/web-distillery/errors";
import type { BackendDistilleryLocal } from "./local";

export interface DistilleryCloudPorts {
  readConfig(): Promise<WebDistilleryConfig>;
  models(): Pick<ChannelModelServices, "createScope"> | undefined;
  fetchRaw?: BackendDistilleryLocal["fetchRaw"];
}
/** Saved preferences and channel/key/network snapshots belong to this background operation. */
export class BackendDistilleryCloud {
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
  constructor(private ports: DistilleryCloudPorts) {}
  fetchJina(
    request: JinaFetchOptions,
    signal: AbortSignal,
    savedConfig?: WebDistilleryConfig
  ) {
    const input = structuredClone(request);
    return this.run(
      signal,
      async (signal, config) => {
        if (!this.ports.fetchRaw)
          throw new DistilleryError(
            "DISTILLERY_RUNTIME_UNAVAILABLE",
            "网页原生运行库不可用，请重新安装当前版本"
          );
        input.url = cloudPageUrl(input.url);
        const payload = await this.ports.fetchRaw(
          jinaRequest(input, config),
          signal
        );
        signal.throwIfAborted();
        return createJinaPage(input, config, payload);
      },
      savedConfig
    );
  }
  fetchDeepSeek(
    request: {
      url: string;
      timeout?: number;
      cleanMode?: boolean;
      format?: string;
    },
    signal: AbortSignal,
    savedConfig?: WebDistilleryConfig
  ) {
    const input = structuredClone(request);
    return this.run(
      signal,
      async (signal, config) => {
        const url = cloudPageUrl(input.url);
        if (input.format !== undefined && input.format !== "markdown")
          throw new DistilleryError(
            "UNSUPPORTED_FORMAT",
            "DeepSeek Fetch 暂不支持所选输出格式"
          );
        return this.withModels(signal, async (scope) => {
          const page = await scope.fetchDeepSeek(
            config.deepseek.profileId || undefined,
            { url, timeout: input.timeout ?? config.network.timeout, signal }
          );
          signal.throwIfAborted();
          return createDeepSeekPage(
            { ...page, url },
            input.cleanMode ?? config.defaultCleanMode
          );
        });
      },
      savedConfig
    );
  }
  searchDeepSeek(
    request: Omit<DeepSeekSearchOptions, "signal">,
    signal: AbortSignal,
    savedConfig?: WebDistilleryConfig
  ) {
    const input = structuredClone(request);
    return this.run(
      signal,
      (signal, config) =>
        this.withModels(signal, (scope) =>
          scope.searchDeepSeek(config.deepseek.profileId || undefined, {
            ...input,
            timeout: input.timeout ?? config.network.timeout,
            signal,
          })
        ),
      savedConfig
    );
  }
  private async withModels<T>(
    signal: AbortSignal,
    execute: (
      scope: Awaited<ReturnType<ChannelModelServices["createScope"]>>
    ) => Promise<T>
  ): Promise<T> {
    const models = this.ports.models();
    if (!models)
      throw new DistilleryError(
        "CHANNEL_UNAVAILABLE",
        "后台渠道服务尚未就绪，请稍后重试"
      );
    const scope = await models.createScope({
      signal,
      headers: {
        appName: "AIO Hub",
        appVersion: version,
        userAgent: `AIOHub/${version}`,
        secChUa: '"AIO Hub"',
        secChUaPlatform: os.platform(),
        acceptLanguage: Intl.DateTimeFormat().resolvedOptions().locale,
      },
    });
    try {
      return await execute(scope);
    } finally {
      await scope.dispose();
    }
  }
  private async run<T>(
    signal: AbortSignal,
    execute: (signal: AbortSignal, config: WebDistilleryConfig) => Promise<T>,
    savedConfig?: WebDistilleryConfig
  ): Promise<T> {
    this.archive.assertAvailable();
    const combined = AbortSignal.any([
      signal,
      this.lifetime.signal,
      AbortSignal.timeout(120000),
    ]);
    if (combined.aborted) return Promise.reject(combined.reason);
    if (this.active.size >= 32)
      return Promise.reject(
        new DistilleryError("DISTILLERY_BUSY", "网页任务较多，请稍后重试")
      );
    const accepted = savedConfig && structuredClone(savedConfig);
    const pending = (async () => {
      const config = accepted ?? structuredClone(await this.ports.readConfig());
      combined.throwIfAborted();
      const result = await execute(combined, config);
      combined.throwIfAborted();
      return result;
    })().finally(() => this.active.delete(pending));
    this.active.add(pending);
    return pending;
  }
  shutdown(): Promise<void> {
    return (this.closing ??= (async () => {
      this.lifetime.abort(
        new DistilleryError("DISTILLERY_CLOSED", "网页服务已关闭")
      );
      await Promise.allSettled(this.active);
    })());
  }
}
