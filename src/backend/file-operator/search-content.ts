// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import ignore from "ignore";
import { fileNamePattern } from "./search-files";
import { isSearchIgnored, type IgnoreScope } from "./search-ignore";
import type { FileContentMatch } from "../../shared/file-operator/types";
import type { ToolArguments } from "../../shared/runtime/tools";
import { ToolRuntimeError } from "../tools/types";
import { MAX_SEARCH_FILE_BYTES } from "../../shared/file-operator/security-defaults";
import { fileVersion, type FileAccess } from "./file-access";

const maxEntries = 20_000;
const maxBytes = 64 * 1024 ** 2;
const maxIgnoreBytes = 64 * 1024;
const timeoutMs = 10_000;
const snippetLength = 320;
const expectedFileError = (error: unknown) =>
  ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(
    (error as NodeJS.ErrnoException).code ?? ""
  );
const samePath = (a: string, b: string) => path.relative(a, b) === "";

function searchOptions(args: ToolArguments) {
  const { query, extensions, caseSensitive, includeHidden } = args;
  const maxResults = Number(args.maxResults ?? 40);
  if (
    typeof query !== "string" ||
    !query.length ||
    query.length > 256 ||
    /[\r\n\0]/.test(query)
  )
    throw new ToolRuntimeError(
      "INVALID_ARGUMENTS",
      "请输入 1–256 字符的单行搜索文本"
    );
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 100)
    throw new ToolRuntimeError("INVALID_ARGUMENTS", "结果上限须为 1–100");
  if (
    extensions !== undefined &&
    (!Array.isArray(extensions) ||
      extensions.length > 32 ||
      extensions.some(
        (ext) => typeof ext !== "string" || !/^\.?[a-z\d_-]{1,24}$/i.test(ext)
      ))
  )
    throw new ToolRuntimeError(
      "INVALID_ARGUMENTS",
      '请提供文件扩展名列表，例如 ["ts", "vue"]'
    );
  const flag = (value: typeof caseSensitive) => {
    if (value === undefined || value === false || value === "false")
      return false;
    if (value === true || value === "true") return true;
    throw new ToolRuntimeError("INVALID_ARGUMENTS", "布尔参数无效");
  };
  return {
    match: new RegExp(
      query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      flag(caseSensitive) ? "u" : "iu"
    ),
    recursive: args.recursive === undefined || flag(args.recursive),
    includeHidden: flag(includeHidden),
    extensions: new Set(
      (extensions as string[] | undefined)?.map((ext) =>
        ext.replace(/^\./, "").toLowerCase()
      )
    ),
    maxResults,
  };
}

const stopWarnings = {
  results: "已达到结果上限，可提高结果上限或缩小搜索范围。",
  entries: "已达到目录扫描上限，请缩小搜索目录。",
  bytes: "已达到读取量上限，请缩小目录或限定文件扩展名。",
  time: "已达到搜索时限，请缩小目录或限定文件扩展名。",
};
type StopReason = keyof typeof stopWarnings;
export async function searchFileContent(
  root: string,
  args: ToolArguments,
  access: FileAccess,
  signal: AbortSignal
) {
  const options = searchOptions(args);
  if (
    args.pattern !== undefined &&
    (typeof args.pattern !== "string" || !args.pattern.trim())
  )
    throw new ToolRuntimeError("INVALID_ARGUMENTS", "请输入文件名模式");
  const pattern =
    typeof args.pattern === "string"
      ? fileNamePattern(args.pattern.trim())
      : undefined;
  const deadline = performance.now() + timeoutMs;
  const matches: FileContentMatch[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let stopReason: StopReason | null = null;
  let entries = 0,
    bytesReadTotal = 0,
    oversized = 0,
    unavailable = 0;
  function stopped() {
    signal.throwIfAborted();
    if (!stopReason && performance.now() >= deadline) stopReason = "time";
    return stopReason !== null;
  }
  async function readText(filename: string, limit: number, ignoreFile = false) {
    try {
      const info = await fs.lstat(filename);
      if (
        !info.isFile() ||
        !info.size ||
        !(await access.security.allowsChild(filename))
      )
        return;
      if (!samePath(filename, await fs.realpath(filename)) || stopped()) return;
      if (info.size > Math.min(limit, access.security.maxSize)) {
        oversized++;
        return;
      }
      const readLimit = Math.min(info.size, maxBytes - bytesReadTotal);
      if (!readLimit) {
        stopReason = "bytes";
        return;
      }
      const handle = await fs.open(
        filename,
        constants.O_RDONLY |
          (constants.O_NOFOLLOW ?? 0) |
          (constants.O_NONBLOCK ?? 0)
      );
      try {
        if (fileVersion(await handle.stat()) !== fileVersion(info)) {
          unavailable++;
          return;
        }
        const bytes = Buffer.alloc(readLimit);
        let offset = 0;
        while (offset < bytes.length) {
          if (stopped()) return;
          // Probe the prefix first so binary files usually cost just one small read.
          const length = offset
            ? bytes.length - offset
            : Math.min(8192, bytes.length);
          const { bytesRead } = await handle.read(bytes, offset, length, null);
          if (!bytesRead) break;
          bytesReadTotal += bytesRead;
          if (bytes.subarray(offset, offset + bytesRead).includes(0)) return;
          offset += bytesRead;
        }
        if (
          offset !== bytes.length ||
          fileVersion(await handle.stat()) !== fileVersion(info)
        ) {
          unavailable++;
          return;
        }
        if (offset < info.size) {
          stopReason = "bytes";
          return;
        }
        try {
          return decoder.decode(bytes);
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
        }
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (!expectedFileError(error)) throw error;
      if (!ignoreFile || (error as NodeJS.ErrnoException).code !== "ENOENT")
        unavailable++;
    }
  }

  const pending: { relative: string; scopes: IgnoreScope[] }[] = [
    { relative: "", scopes: [] },
  ];
  while (pending.length && !stopped()) {
    const { relative, scopes } = pending.pop()!;
    const directory = path.join(root, relative);
    try {
      if (!samePath(directory, await fs.realpath(directory))) {
        unavailable++;
        continue;
      }
      if (relative && !(await access.security.allowsChild(directory))) continue;
      const rules = await readText(
        path.join(directory, ".gitignore"),
        maxIgnoreBytes,
        true
      );
      if (stopped()) break;
      const active = rules
        ? [
            ...scopes,
            {
              base: relative,
              matcher: ignore({ ignorecase: process.platform === "win32" }).add(
                rules
              ),
            },
          ]
        : scopes;
      for await (const entry of await fs.opendir(directory)) {
        if (stopped()) break;
        if (++entries > maxEntries) {
          stopReason = "entries";
          break;
        }
        const isDirectory = entry.isDirectory();
        const name =
          process.platform === "win32" ? entry.name.toLowerCase() : entry.name;
        if (
          (!isDirectory && !entry.isFile()) ||
          name === ".git" ||
          (isDirectory && name === "node_modules") ||
          (!options.includeHidden && entry.name.startsWith("."))
        )
          continue;
        const rel = relative ? `${relative}/${entry.name}` : entry.name;
        if (isSearchIgnored(rel, isDirectory, active)) continue;
        if (isDirectory) {
          if (options.recursive)
            pending.push({ relative: rel, scopes: active });
          continue;
        }
        if (
          (pattern && !pattern.test(entry.name)) ||
          (options.extensions.size &&
            !options.extensions.has(
              path.extname(entry.name).slice(1).toLowerCase()
            ))
        )
          continue;
        const text = await readText(
          path.join(directory, entry.name),
          MAX_SEARCH_FILE_BYTES
        );
        if (!text || stopped()) continue;
        let lineNumber = 0;
        for (const line of text.split(/\r\n?|\n/)) {
          lineNumber++;
          if ((lineNumber & 1023) === 0 && stopped()) break;
          const hit = options.match.exec(line);
          if (!hit) continue;
          if (matches.length >= options.maxResults) {
            stopReason = "results";
            break;
          }
          const start =
            line.length > snippetLength ? Math.max(0, hit.index - 32) : 0;
          const end = start + snippetLength;
          matches.push({
            relativePath: rel,
            lineNumber,
            snippet:
              (start ? "…" : "") +
              line.slice(start, end) +
              (end < line.length ? "…" : ""),
          });
        }
      }
    } catch (error) {
      if (!relative || !expectedFileError(error)) throw error;
      unavailable++;
    }
  }
  stopped();
  // Recheck the saved policy and original root alias before publishing any snippets.
  await access.guard();
  const warnings: string[] = [];
  if (stopReason) warnings.push(stopWarnings[stopReason]);
  if (oversized)
    warnings.push(`已跳过 ${oversized} 个超过读取大小上限的文件。`);
  if (unavailable)
    warnings.push(`已跳过 ${unavailable} 个无法读取或在扫描期间变化的条目。`);
  return { directoryPath: root, matches, stopReason, warnings };
}
