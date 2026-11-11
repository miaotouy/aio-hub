// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import {
  containedApplicationPath,
  applicationPath,
} from "../host/application-files";
import { fileTypeFromBuffer } from "file-type";
import { FileSecurity } from "../host/file-security";
import { DocumentConverter, type PreparedDocument } from "./document-converter";
import { holdConversionWorkspace } from "./conversion-workspaces";
import type { DocumentProcess } from "./document-process";
import { extractOfficeText } from "./office-text";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";

const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_BYTES = 16 * 1024 * 1024;
const formats: Record<string, { mime: string; target: string }> = {
  doc: { mime: "application/msword", target: "docx" },
  ppt: { mime: "application/vnd.ms-powerpoint", target: "pptx" },
  xls: { mime: "application/vnd.ms-excel", target: "xlsx" },
};
/** Own temporary conversion work; never pass an external user path to a converter. */
export class LegacyDocumentText {
  private lifetime = new AbortController();
  private pending = new Set<Promise<void>>();
  constructor(
    private root: string,
    private run?: DocumentProcess
  ) {}

  async read(
    name: string,
    bytes: Uint8Array,
    maxBytes: number,
    signal: AbortSignal
  ): Promise<string> {
    const combined = AbortSignal.any([signal, this.lifetime.signal]);
    combined.throwIfAborted();
    const extension = path.extname(name).slice(1).toLowerCase();
    const format = formats[extension];
    if (!format) throw new Error("请选择 DOC、PPT 或 XLS 文档");
    const limit = Math.min(maxBytes, MAX_DOCUMENT_BYTES);
    if (!Number.isSafeInteger(limit) || limit < 0 || bytes.byteLength > limit)
      throw new Error("文档超过读取大小限制，请拆分文件后重试");
    // Converter detection may start COM too. Serialize both detection and conversion.
    const previous = Array.from(this.pending);
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.pending.add(done);
    let relative: string | undefined;
    let prepared: PreparedDocument | undefined;
    let releaseWorkspace: (() => void) | undefined;
    try {
      await waitForOwnerOperation(() => Promise.all(previous), combined);
      combined.throwIfAborted();
      relative = "work/conversions/read-" + crypto.randomUUID();
      const directory = applicationPath(this.root, relative);
      await fs.mkdir(directory, { recursive: true });
      releaseWorkspace = await holdConversionWorkspace(directory);
      const source = path.join(directory, "input." + extension);
      await fs.writeFile(source, bytes, { flag: "wx" });
      combined.throwIfAborted();
      const converter = new DocumentConverter({
        root: this.root,
        emit() {},
        run: this.run,
        detectMime: async () => format.mime,
      });
      prepared = await converter.prepare(
        source,
        directory,
        name,
        combined,
        limit
      );
      // This reader owns the whole unique workspace, including converter output/profile.
      if (prepared.path === source)
        throw new Error(
          `${extension.toUpperCase()} 转换暂不可用，请在资产管理器「文件操作 → 文档转换设置」中启用并配置转换器；也可另存为 ${format.target.toUpperCase()} 后读取`
        );
      combined.throwIfAborted();
      const outputRelative = path
        .relative(directory, prepared.path)
        .split(path.sep)
        .join("/");
      const output = await containedApplicationPath(
        applicationPath(this.root, relative),
        outputRelative
      );
      const security = new FileSecurity({
        sandboxMode: "whitelist",
        allowedDirectories: [directory],
        blackListRules: [],
        maxFileSize: limit,
      });
      const content = await security.readBytes(output);
      await containedApplicationPath(
        applicationPath(this.root, relative),
        outputRelative
      );
      combined.throwIfAborted();
      if ((await fileTypeFromBuffer(content))?.ext !== format.target)
        throw new Error("转换结果格式发生变化，请重新读取文档");
      const text = await extractOfficeText(content, format.target);
      combined.throwIfAborted();
      if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES)
        throw new Error("文档正文超过读取上限，请拆分文件后重试");
      return text;
    } finally {
      try {
        try {
          await prepared?.cleanup();
        } finally {
          if (relative) {
            const directory = applicationPath(this.root, relative);
            await fs.rm(directory, { recursive: true, force: true });
          }
        }
      } finally {
        releaseWorkspace?.();
        this.pending.delete(done);
        release();
      }
    }
  }
  async shutdown() {
    this.lifetime.abort();
    await Promise.all(Array.from(this.pending));
  }
}
