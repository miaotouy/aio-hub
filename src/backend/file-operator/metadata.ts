// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { createRequire } from "node:module";
import { ToolRuntimeError } from "../tools/types";
export interface FileMetadataSnapshot {
  apply(filename: string): Promise<void>;
  dispose(): void;
}
interface FileMetadataAddon {
  assertFileReplacementSupported(filename: string): Promise<void>;
  captureFileMetadata(filename: string): Promise<FileMetadataSnapshot>;
}
let runtimeRoot: string | undefined;
let addon: FileMetadataAddon | undefined;
/** One bundled native ABI for both desktop hosts; tests stage this same addon explicitly. */
export function configureFileMetadataRuntime(root: string) {
  if (!path.isAbsolute(root)) throw Error("文件元数据运行库路径无效");
  if (runtimeRoot && path.resolve(root) !== runtimeRoot)
    throw Error("文件元数据运行库已配置");
  runtimeRoot = path.resolve(root);
}
function metadataAddon(): FileMetadataAddon {
  if (addon) return addon;
  try {
    const root = runtimeRoot ?? process.env.AIO_FILE_METADATA_RUNTIME_ROOT;
    if (!root || !path.isAbsolute(root))
      throw Error("Missing native metadata runtime");
    const loaded = createRequire(import.meta.url)(
      path.join(root, "native-runtime/knowledge-addon.node")
    ) as FileMetadataAddon;
    if (
      typeof loaded.captureFileMetadata !== "function" ||
      typeof loaded.assertFileReplacementSupported !== "function"
    )
      throw Error("Native metadata runtime ABI is unavailable");
    addon = loaded;
    return addon;
  } catch (cause) {
    throw new ToolRuntimeError(
      "FILE_METADATA_RUNTIME_UNAVAILABLE",
      "文件元数据运行库不可用，请修复应用安装后重试",
      { cause: String(cause) }
    );
  }
}
function auditAccessFailure(cause: unknown): void {
  if (
    cause instanceof Error &&
    cause.message.startsWith("FILE_METADATA_AUDIT_ACCESS_REQUIRED:")
  )
    throw new ToolRuntimeError(
      "FILE_METADATA_AUDIT_ACCESS_REQUIRED",
      "完整保留文件审计属性需要 Windows 审计权限，请使用具备该权限的身份重试",
      { cause: cause.message }
    );
}
function captureFailure(cause: unknown): never {
  auditAccessFailure(cause);
  if (
    cause instanceof Error &&
    cause.message.startsWith("FILE_METADATA_UNSUPPORTED:")
  )
    throw new ToolRuntimeError(
      "FILE_METADATA_UNSUPPORTED",
      "该文件或目标卷的存储属性暂不支持安全保留，请使用系统文件工具处理",
      { cause: cause.message }
    );
  throw new ToolRuntimeError(
    "FILE_METADATA_CAPTURE_FAILED",
    "无法读取文件权限或扩展属性，请检查访问权限与目标卷能力后重试",
    { cause: String(cause) }
  );
}
/** Check the publication volume before creating journals, parents or an old-target holding area. */
export async function assertFileReplacementSupported(
  filename: string
): Promise<void> {
  const runtime = metadataAddon();
  try {
    await runtime.assertFileReplacementSupported(filename);
  } catch (cause) {
    captureFailure(cause);
  }
}
export async function captureFileMetadata(
  filename: string
): Promise<FileMetadataSnapshot> {
  const runtime = metadataAddon();
  try {
    const saved = await runtime.captureFileMetadata(filename);
    return {
      dispose: () => saved.dispose(),
      async apply(target) {
        try {
          await saved.apply(target);
        } catch (cause) {
          auditAccessFailure(cause);
          throw new ToolRuntimeError(
            "FILE_METADATA_PRESERVATION_FAILED",
            "文件权限或扩展属性无法完整保留，请检查源文件与目标卷能力后重试",
            { cause: String(cause) }
          );
        }
      },
    };
  } catch (cause) {
    captureFailure(cause);
  }
}
