// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { applicationPath } from "./application-files";
import {
  ModelPreferencesError,
  type ModelPreferences,
} from "../../llm-apis/execution/modelPreferences";
const MAX_BYTES = 2 * 1024 * 1024;
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid preferences object");
  return value as Record<string, unknown>;
};

/** Read-only policy projection over host-selected paths; VCP credentials never leave this reader. */
export class NodeModelPreferences {
  constructor(private root: string) {}
  private async read(
    relative: "app-settings/settings.json" | "vcp-connector/config.json",
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        const filename = applicationPath(this.root, relative);
        let file;
        try {
          file = await fs.open(filename, "r");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
          throw error;
        }
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.size > MAX_BYTES)
            throw new TypeError("Invalid preferences file");
          const content = await file.readFile("utf8");
          if (Buffer.byteLength(content, "utf8") > MAX_BYTES)
            throw new TypeError("Preferences file too large");
          signal?.throwIfAborted();
          return object(JSON.parse(content.replace(/^\uFEFF/, "")));
        } finally {
          await file.close();
        }
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        // Existing UI settings writes replace the JSON contents in place.
        if (error instanceof SyntaxError && attempt < 2) {
          await delay(25, undefined, { signal });
          continue;
        }
        throw new ModelPreferencesError(
          relative.startsWith("app-settings/")
            ? "网络设置读取失败，请在设置中重新保存代理配置后重试"
            : "VCP 配置读取失败，请重新保存连接设置后重试"
        );
      }
    }
  }
  async loadProxy(signal?: AbortSignal): Promise<ModelPreferences["proxy"]> {
    const settings = await this.read("app-settings/settings.json", signal);
    const invalidProxy = () =>
      new ModelPreferencesError(
        "代理配置无效，请在设置中重新选择代理模式和地址"
      );
    let proxy: Record<string, unknown>;
    try {
      proxy = settings.proxy === undefined ? {} : object(settings.proxy);
    } catch {
      throw invalidProxy();
    }
    const mode = proxy.mode === undefined ? "system" : proxy.mode;
    if (
      typeof mode !== "string" ||
      !["none", "system", "custom"].includes(mode) ||
      (proxy.customUrl !== undefined && typeof proxy.customUrl !== "string")
    )
      throw invalidProxy();
    signal?.throwIfAborted();
    return {
      mode: mode as ModelPreferences["proxy"]["mode"],
      ...(proxy.customUrl === undefined
        ? {}
        : { customUrl: proxy.customUrl as string }),
    };
  }
  async load(signal?: AbortSignal): Promise<ModelPreferences> {
    const [proxy, vcp] = await Promise.all([
      this.loadProxy(signal),
      this.read("vcp-connector/config.json", signal),
    ]);
    if (vcp.wsUrl !== undefined && typeof vcp.wsUrl !== "string")
      throw new ModelPreferencesError(
        "VCP 连接地址无效，请重新保存连接设置后重试"
      );
    signal?.throwIfAborted();
    return {
      proxy,
      vcpWsUrl: (vcp.wsUrl as string | undefined) ?? "",
    };
  }
}
