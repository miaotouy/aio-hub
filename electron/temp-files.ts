// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { containedApplicationPath } from "../src/background-runtime/host/application-files";
import {
  canonicalPath,
  resolveSecurityPath,
  withinPath,
} from "./file-security";

export async function tempFileCommand(
  root: string,
  command: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const shared = await containedApplicationPath(root, "temp/aiohub-shared");
  if (command === "write_temp_files") {
    if (
      typeof args.source !== "string" ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(args.source)
    )
      throw new Error("临时文件来源需为有效的单个名称");
    if (!Array.isArray(args.files)) throw new Error("缺少临时文件列表");
    const files = args.files.map(
      (file: { filename?: unknown; content_base64?: unknown }) => {
        if (
          !file ||
          typeof file.filename !== "string" ||
          typeof file.content_base64 !== "string"
        )
          throw new Error("临时文件数据无效");
        const bytes = Buffer.from(file.content_base64, "base64");
        if (bytes.toString("base64") !== file.content_base64)
          throw new Error("base64 解码失败");
        const extension = path.extname(file.filename).slice(1);
        return {
          bytes,
          extension: /^[a-zA-Z0-9]{1,16}$/.test(extension) ? extension : "bin",
        };
      }
    );
    const written: string[] = [];
    try {
      for (const file of files) {
        const name =
          args.source +
          "/" +
          args.source +
          "_" +
          crypto.randomUUID() +
          "." +
          file.extension;
        const target = await containedApplicationPath(shared, name);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, file.bytes, { flag: "wx" });
        written.push(target);
      }
      return written;
    } catch (error) {
      await Promise.all(written.map((file) => fs.unlink(file).catch(() => {})));
      throw error;
    }
  }
  if (command !== "cleanup_temp_files") throw new Error("未知临时文件命令");
  if (!Array.isArray(args.paths)) throw new Error("缺少临时文件路径列表");
  const errors: string[] = [];
  const realRoot = await canonicalPath(shared);
  for (const filename of args.paths) {
    try {
      if (typeof filename !== "string" || !path.isAbsolute(filename))
        throw new Error("需要绝对路径");
      const real = await resolveSecurityPath(filename);
      if (!withinPath(real, realRoot) || real === realRoot)
        throw new Error("路径不在共享临时目录内");
      await fs.unlink(filename).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    } catch (error) {
      errors.push(String(error));
    }
  }
  if (errors.length) throw new Error("部分文件删除失败: " + errors.join("; "));
}
