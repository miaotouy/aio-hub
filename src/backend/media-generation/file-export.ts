// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import type { Asset } from "../../types/asset-management";
import type { ContextFilePolicy } from "../../background-runtime/host/context-file-policy";
import { canonicalPath } from "../../background-runtime/host/file-security";
import { MIME_TYPE_MAP } from "../../utils/fileTypeMetadata";
import type { JsonValue, ToolArguments } from "../../shared/runtime/tools";
import {
  createFileAccess,
  fileVersion,
  targetPath,
} from "../file-operator/file-access";
import { FileOperationLanes } from "../file-operator/lanes";
import type { FileReplacementJournals } from "../file-operator/transfer-journal";
import { publishFile } from "../file-operator/transfer";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";

const stat = (filename: string) =>
  fs.lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });

export interface MediaExportResult {
  success: boolean;
  files: { assetId: string; path: string }[];
  error?: { code: string; message: string; details?: JsonValue };
}

export interface PreparedMediaExport {
  save(assets: readonly Asset[]): Promise<MediaExportResult>;
}

/** Chat assets authorize the source; the saved file policy authorizes every external target. */
export class MediaFileExports {
  private access;
  private lanes = new FileOperationLanes();
  constructor(
    root: string,
    loadPolicy: () => Promise<ContextFilePolicy>,
    private journals: FileReplacementJournals,
    private resolveAssetPath: (
      relative: string,
      signal: AbortSignal
    ) => Promise<string>
  ) {
    this.access = createFileAccess(root, loadPolicy);
  }

  async prepare(
    args: Readonly<ToolArguments>,
    count: number,
    context: ToolCallContext
  ): Promise<PreparedMediaExport | undefined> {
    if (args.export_path === undefined) return;
    if (typeof args.export_path !== "string" || !args.export_path.trim())
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "请提供有效的导出绝对路径"
      );
    if (
      args.allow_overwrite !== undefined &&
      typeof args.allow_overwrite !== "boolean"
    )
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "allow_overwrite 需要布尔值"
      );
    const destination = targetPath(args.export_path);
    const access = await this.access.authorize(
      "export_media",
      [destination],
      context,
      "write"
    );
    const existing = await stat(destination);
    const directory =
      /[\\/]$/.test(args.export_path) || existing?.isDirectory() === true;
    if (
      existing &&
      (existing.isSymbolicLink() ||
        (directory ? !existing.isDirectory() : !existing.isFile()))
    )
      throw new ToolRuntimeError(
        "INVALID_FILE_PATH",
        "请选择普通文件或目录作为导出目标"
      );
    if (!directory && count > 1)
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "多份生成结果请指定导出目录，目录路径以 / 或 \\ 结尾"
      );
    if (!directory) {
      if (!path.extname(destination))
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "导出文件请带扩展名，导出目录请以 / 或 \\ 结尾"
        );
      await access.guard([path.dirname(destination)]);
    }
    const overwrite =
      access.overwritePolicy === "always" ||
      (access.overwritePolicy === "follow" && args.allow_overwrite === true);
    if (!directory && existing && !overwrite)
      throw new ToolRuntimeError(
        "FILE_EXISTS",
        "导出目标已存在，请允许覆盖或选择其他路径"
      );
    const expected = !directory && existing ? fileVersion(existing) : null;

    return {
      save: async (assets) => {
        const files: MediaExportResult["files"] = [];
        try {
          await access.guard();
          if (!assets.length)
            throw new ToolRuntimeError(
              "MEDIA_ASSET_UNAVAILABLE",
              "生成任务未返回可导出的资产"
            );
          const uniqueAssets = [
            ...new Map(assets.map((asset) => [asset.id, asset])).values(),
          ];
          if (!directory && uniqueAssets.length !== 1)
            throw new ToolRuntimeError(
              "INVALID_ARGUMENTS",
              "本次返回多份成品，请将资产复制到导出目录"
            );
          // Determine and authorize all names before publishing the first file.
          const targets = uniqueAssets.map((asset) => {
            const extension = path.extname(asset.path);
            if (!extension || !/^[.][a-z0-9]+$/i.test(extension))
              throw new ToolRuntimeError(
                "INVALID_FILE_PATH",
                "资产文件扩展名无效"
              );
            const target = targetPath(
              directory
                ? path.join(destination, path.basename(asset.path))
                : destination
            );
            const selectedExtension = path
              .extname(target)
              .slice(1)
              .toLowerCase();
            if (
              !selectedExtension ||
              (MIME_TYPE_MAP[selectedExtension] !== asset.mimeType &&
                selectedExtension !== extension.slice(1).toLowerCase())
            )
              throw new ToolRuntimeError(
                "MEDIA_EXPORT_FORMAT_MISMATCH",
                `导出文件扩展名与实际格式 ${asset.mimeType} 不一致，请使用 ${extension}`
              );
            return { asset, target };
          });
          if (
            new Set(targets.map(({ target }) => target.toLowerCase())).size !==
            targets.length
          )
            throw new ToolRuntimeError(
              "FILE_PATH_CONFLICT",
              "生成结果文件名重复，请分别复制到目标目录"
            );
          for (const { target } of targets) await access.guard([target]);
          context.reportProgress("正在导出媒体", 0.95);
          for (const { asset, target } of targets) {
            await this.lanes.run([target], context.signal, async () => {
              await access.guard([target]);
              const current = await stat(target);
              if (current && (!current.isFile() || current.isSymbolicLink()))
                throw new ToolRuntimeError(
                  "INVALID_FILE_PATH",
                  "导出目标需要是普通文件"
                );
              if (directory && current && !overwrite)
                throw new ToolRuntimeError(
                  "FILE_EXISTS",
                  "导出目标已存在，请允许覆盖或选择其他路径"
                );
              const source = await this.resolveAssetPath(
                asset.path,
                context.signal
              );
              const sourcePath = await canonicalPath(source);
              if (sourcePath === (await canonicalPath(target)))
                throw new ToolRuntimeError(
                  "FILE_PATH_CONFLICT",
                  "请选择资产原文件以外的导出位置"
                );
              const { bytes } = await this.access.readBytes(
                source,
                {
                  ...access,
                  // The resolver restricts this one source to the asset storage domain.
                  guard: async () => {
                    await access.guard([target]);
                    if (
                      (await canonicalPath(
                        await this.resolveAssetPath(asset.path, context.signal)
                      )) !== sourcePath
                    )
                      throw new ToolRuntimeError(
                        "FILE_PATH_CHANGED",
                        "资产路径已变化，请重新查询资产"
                      );
                  },
                },
                context.signal
              );
              const saved = await publishFile(
                target,
                bytes,
                directory ? (current ? fileVersion(current) : null) : expected,
                access,
                context,
                this.journals
              );
              files.push({ assetId: asset.id, path: saved });
            });
          }
          return { success: true, files };
        } catch (error) {
          context.signal.throwIfAborted();
          return {
            success: false,
            files,
            error: {
              code:
                error instanceof ToolRuntimeError
                  ? error.code
                  : "MEDIA_EXPORT_FAILED",
              message: `媒体已生成入库，导出未完成：${error instanceof Error ? error.message : String(error)}。可按资产 ID 查询原文件路径后补存。`,
              ...(error instanceof ToolRuntimeError &&
              error.details !== undefined
                ? { details: error.details }
                : {}),
            },
          };
        }
      },
    };
  }
}
