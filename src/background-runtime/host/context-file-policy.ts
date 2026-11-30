// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import path from "node:path";
import { getToolWorkDirectory } from "./tool-work-directory";
import type { AgentFileSecurity } from "./file-security";
import {
  DEFAULT_MAX_FILE_SIZE,
  DEFAULT_MAX_READ_TEXT_BYTES,
  MAX_READ_TEXT_BYTES,
} from "../../shared/file-operator/security-defaults";
import { JsonDocumentFile } from "../../backend/storage/json-document";

export type ContextFilePolicy = Omit<AgentFileSecurity, "approvalGranted"> & {
  overwritePolicy?: "follow" | "always" | "never";
  maxReadTextBytes?: number;
};
/** Reads the existing persisted policy on every access; never repairs or rewrites bad storage. */
export class ContextFilePolicyReader {
  constructor(
    private root: string,
    readonly getDefaultDirectories: () => Promise<string[]>
  ) {}
  async load(): Promise<ContextFilePolicy> {
    const file = new JsonDocumentFile({
      root: this.root,
      file: "aio-file-operator/config.json",
      code: "FILE_SETTINGS",
      label: "文件安全配置",
      limit: 1024 ** 2,
    });
    try {
      return await this.normalize((await file.read()).value);
    } finally {
      await file.shutdown();
    }
  }
  async normalize(
    loaded: Record<string, unknown>,
    workspace?: string
  ): Promise<ContextFilePolicy> {
    const mode =
      loaded.sandboxMode === undefined ? "whitelist" : loaded.sandboxMode;
    if (mode !== "whitelist" && mode !== "blacklist")
      throw new Error("文件沙箱模式无效");
    const size =
      loaded.maxFileSize === undefined
        ? DEFAULT_MAX_FILE_SIZE
        : loaded.maxFileSize;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)
      throw new Error("文件大小限制无效");
    const maxReadTextBytes =
      loaded.maxReadTextBytes === undefined
        ? DEFAULT_MAX_READ_TEXT_BYTES
        : loaded.maxReadTextBytes;
    if (
      typeof maxReadTextBytes !== "number" ||
      !Number.isSafeInteger(maxReadTextBytes) ||
      maxReadTextBytes < 1024 ||
      maxReadTextBytes > MAX_READ_TEXT_BYTES
    )
      throw new Error("单次读取正文上限无效，请重新保存配置");
    const defaults =
      loaded.allowedDirectories === undefined
        ? await this.getDefaultDirectories()
        : [];
    const directories =
      loaded.allowedDirectories === undefined
        ? defaults
        : loaded.allowedDirectories;
    const validPath = (value: unknown): value is string =>
      typeof value === "string" &&
      !!value &&
      !value.includes("\0") &&
      path.isAbsolute(value);
    if (!Array.isArray(directories) || directories.length > 4096)
      throw new Error("文件白名单目录无效");
    const rules =
      loaded.blackListRules === undefined ? [] : loaded.blackListRules;
    if (!Array.isArray(rules) || rules.length > 4096)
      throw new Error("文件访问规则无效");
    const blackListRules = rules.map((rule) => {
      if (
        !rule ||
        typeof rule !== "object" ||
        !validPath(rule.path) ||
        !["block", "approve"].includes(rule.type)
      )
        throw new Error("文件访问规则无效");
      return {
        path: rule.path as string,
        type: rule.type as "block" | "approve",
      };
    });
    workspace ??= await getToolWorkDirectory(this.root);
    const key = (value: string) =>
      process.platform === "win32"
        ? path.resolve(value).toLowerCase()
        : path.resolve(value);
    const workKey = key(workspace);
    // Matches the file tool: the application-owned workspace remains available in whitelist mode.
    const allowedDirectories = [
      ...new Map(
        // Previous defaults used relative directory names, which grant no access.
        directories
          .filter(validPath)
          .filter((value) => key(value) !== workKey)
          .map((value) => [key(value), value])
      ).values(),
      workspace,
    ];
    if (
      loaded.overwritePolicy !== undefined &&
      !["follow", "always", "never"].includes(String(loaded.overwritePolicy))
    )
      throw new Error("文件覆盖策略无效，请重新保存配置");
    return {
      ...(loaded.overwritePolicy === undefined
        ? {}
        : {
            overwritePolicy: loaded.overwritePolicy as
              "follow" | "always" | "never",
          }),
      allowedDirectories,
      blackListRules,
      sandboxMode: mode,
      maxFileSize: size,
      maxReadTextBytes,
    };
  }
}
