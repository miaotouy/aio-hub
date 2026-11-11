// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { createRequire } from "node:module";
export interface DataDirectoryLock {
  release(): void;
}
/** Keep the native handle alive until all application-owned services have drained. */
export function acquireDataDirectoryLock(
  root: string,
  hostRoot: string
): DataDirectoryLock {
  const addon = createRequire(import.meta.url)(
    path.join(hostRoot, "native-runtime/knowledge-addon.node")
  ) as {
    DataDirectoryLock: new (root: string) => DataDirectoryLock;
  };
  return new addon.DataDirectoryLock(root);
}
