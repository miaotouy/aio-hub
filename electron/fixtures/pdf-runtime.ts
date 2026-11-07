// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
export async function installPdfRuntimeFixture(root: string) {
  const target = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "win32" ? "pc-windows-msvc" : process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`;
  await promisify(execFile)(
    "bun",
    [
      "-e",
      `import {preparePdfRuntime} from ${JSON.stringify(path.resolve("scripts/prepare-pdf-runtime.ts").replaceAll("\\", "/"))};await preparePdfRuntime(${JSON.stringify(root)},${JSON.stringify(target)});`,
    ],
    { windowsHide: true, timeout: 30000 }
  );
}
