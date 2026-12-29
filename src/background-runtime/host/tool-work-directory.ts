// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { readStorageSettings, storageDirectory } from "./storage-settings";
import { applicationPath, canonicalPath } from "./application-files";

/** The shared directory is user-selectable. Session files live outside that implicit grant. */
export async function sessionWorkspaces(root: string, sessionId?: string) {
  const base = applicationPath(await canonicalPath(root), "chat-workspaces");
  // Imported session IDs are opaque and may not be portable filesystem names.
  const current = sessionId
    ? path.join(
        base,
        createHash("sha256").update(sessionId).digest("hex").slice(0, 24)
      )
    : undefined;
  if (
    (await canonicalPath(base)) !== base ||
    (current && (await canonicalPath(current)) !== current)
  )
    throw new Error("会话工作区路径已变化，请检查目录链接");
  return { base, current };
}

export async function openWorkspaceDirectory(root: string, sessionId?: string) {
  const target = await getToolWorkDirectory(root, sessionId);
  await fs.mkdir(target, { recursive: true });
  if ((await getToolWorkDirectory(root, sessionId)) !== target)
    throw new Error("工作区位置已变化，请重试");
  return target;
}

export async function getToolWorkDirectory(
  root: string,
  sessionId?: string
): Promise<string> {
  if (sessionId) return (await sessionWorkspaces(root, sessionId)).current!;
  const settings = await readStorageSettings(root);
  return storageDirectory(root, "workspace", settings.customToolWorkDir);
}
