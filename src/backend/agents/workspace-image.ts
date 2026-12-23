// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import type { AgentFileSecurity } from "../../background-runtime/host/file-security";
import { decodeWorkspaceReference } from "../file-operator/file-access";
import { resolveWorkspaceFile } from "../chat/workspace-file";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";

/** Only current-session files can become inspection inputs or a private copy. */
export function workspaceImageReader(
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
    const file = await resolveWorkspaceFile(
      root,
      context.chatSessionId,
      relative,
      await policy()
    );
    const bytes = await fs.readFile(file.path, { signal: context.signal });
    const { fileTypeFromBuffer } = await import("file-type");
    const detected = await fileTypeFromBuffer(bytes).catch(() => undefined);
    if (!detected?.mime.startsWith("image/") || bytes.length !== file.size)
      throw new ToolRuntimeError(
        "INVALID_IMAGE",
        "请选择工作区中已写完的图片文件"
      );
    return { bytes, mimeType: detected.mime, ext: detected.ext };
  };
}
