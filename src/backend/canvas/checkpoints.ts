// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import nodeFs from "node:fs";
import git from "isomorphic-git";
import { applicationPath } from "../../background-runtime/host/application-files";
import { canvasTree } from "./project-files";
import { normalizeCanvasRelativePath } from "../../shared/canvas/paths";
export async function canvasGitStatus(dir: string) {
  const matrix = await git.statusMatrix({
    fs: nodeFs,
    dir,
    refresh: false,
    filter: (file) => file !== ".canvas.json" && !file.startsWith(".git/"),
  });
  return matrix.filter(
    ([, head, workdir, stage]) => head !== workdir || stage !== head
  );
}
/** All Git writes are confined to a new private copy; the owner publishes the complete checkpoint. */
export async function prepareCanvasCheckpoint(
  dir: string,
  action: "commit" | "discard",
  message: string,
  signal: AbortSignal
) {
  const rows = await canvasGitStatus(dir);
  if (action === "commit") {
    for (const [file, , workdir] of rows) {
      signal.throwIfAborted();
      normalizeCanvasRelativePath(file);
      if (workdir === 0) await git.remove({ fs: nodeFs, dir, filepath: file });
      else await git.add({ fs: nodeFs, dir, filepath: file });
    }
    await git.commit({
      fs: nodeFs,
      dir,
      message: message.trim() || `Update ${rows.length} files`,
      author: { name: "AIO Hub Canvas", email: "canvas@aiohub.internal" },
    });
  } else {
    // Untracked working files are retained in the original checkpoint's recovery directory.
    for (const [file, head] of rows) {
      signal.throwIfAborted();
      normalizeCanvasRelativePath(file);
      if (head === 0) {
        await git.remove({ fs: nodeFs, dir, filepath: file });
        await fs
          .unlink(await applicationPath(dir, file))
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          });
      }
    }
    await git.checkout({
      fs: nodeFs,
      dir,
      ref: "HEAD",
      force: true,
      noUpdateHead: true,
    });
  }
  return (await canvasTree(dir)).files.filter(
    (file) => file !== ".canvas.json" && !file.startsWith(".git/")
  ).length;
}
