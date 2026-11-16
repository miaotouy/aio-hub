// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import path from "node:path";
let addon:
  | { regexFileCommand(command: string, args: string): Promise<string> }
  | undefined;
export async function regexFileCommand(
  root: string,
  command: string,
  args: Record<string, unknown>
): Promise<unknown> {
  addon ??= createRequire(import.meta.url)(
    path.join(root, "native-runtime/knowledge-addon.node")
  );
  return JSON.parse(
    await addon!.regexFileCommand(command, JSON.stringify(args))
  );
}
