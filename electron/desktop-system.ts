// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import path from "node:path";

export interface WallpaperInfo {
  monitorIndex: number;
  monitorName: string;
  path: string;
}
let addon:
  | {
      getSystemWallpapers(): Promise<string>;
      dragInputState(): { pressed: boolean; escape: boolean } | null;
    }
  | undefined;
export async function getSystemWallpapers(
  root: string
): Promise<WallpaperInfo[]> {
  addon ??= createRequire(import.meta.url)(
    path.join(root, "native-runtime/knowledge-addon.node")
  );
  return JSON.parse(await addon!.getSystemWallpapers());
}

export function dragInputState(
  root: string
): { pressed: boolean; escape: boolean } | null {
  if (process.platform !== "win32") return null;
  addon ??= createRequire(import.meta.url)(
    path.join(root, "native-runtime/knowledge-addon.node")
  );
  return addon!.dragInputState();
}
