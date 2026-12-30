// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { detectAssetImage } from "../../background-runtime/assets/asset-mime";
import type { AgentFileSecurity } from "../../background-runtime/host/file-security";
import { decodeWorkspaceReference } from "../file-operator/file-access";
import { resolveWorkspaceFile } from "../chat/workspace-file";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";

/** Resolve both image inputs and JSON manifests inside the active session. */
function workspaceReader(
  root: string,
  policy: () => Promise<AgentFileSecurity>
) {
  return async (source: string, context: ToolCallContext) => {
    const relative = decodeWorkspaceReference(source);
    if (
      !source.startsWith("workspace:") ||
      !relative ||
      path.isAbsolute(relative)
    )
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "请用 workspace: 加会话工作区相对路径"
      );
    return resolveWorkspaceFile(
      root,
      context.chatSessionId,
      relative,
      await policy()
    );
  };
}

export function workspaceJsonReader(
  root: string,
  policy: () => Promise<AgentFileSecurity>
) {
  const resolve = workspaceReader(root, policy);
  return async (source: string, context: ToolCallContext): Promise<unknown> => {
    const file = await resolve(source, context);
    if (file.size > 4 * 1024 * 1024)
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "请将素材清单拆分为 4 MiB 以内的 JSON 文件"
      );
    const content = await fs.readFile(file.path, {
      encoding: "utf8",
      signal: context.signal,
    });
    try {
      return JSON.parse(content.replace(/^\uFEFF/, ""));
    } catch {
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "请检查 sourceFile 的 UTF-8 编码和 JSON 格式"
      );
    }
  };
}

/** Read current-session images for inspection, generation or collection. */
export function workspaceImageReader(
  root: string,
  policy: () => Promise<AgentFileSecurity>
) {
  const resolve = workspaceReader(root, policy);
  return async (source: string, context: ToolCallContext) => {
    const file = await resolve(source, context);
    const bytes = await fs.readFile(file.path, { signal: context.signal });
    if (bytes.length !== file.size)
      throw new ToolRuntimeError(
        "WORKSPACE_IMAGE_INCOMPLETE",
        "工作区图片在读取时发生变化，请在写完后重试"
      );
    const detected = await detectAssetImage(bytes);
    if (!detected)
      throw new ToolRuntimeError("INVALID_IMAGE", "无法识别工作区图片格式");
    return { bytes, mimeType: detected.mime, ext: detected.ext };
  };
}
