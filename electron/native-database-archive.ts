// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { lstatSync } from "node:fs";
import path from "node:path";
/** Fail closed on unreadable or redirected recovery journals before any native database opens. */
export function nativeArchiveRecoveryPending(root: string) {
  try {
    lstatSync(path.join(root, "backend/repository-restores/journal.sqlite"));
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}
