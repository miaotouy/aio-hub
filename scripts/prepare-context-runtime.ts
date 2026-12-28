// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { prepareOcrRuntime } from "./prepare-ocr-runtime";
import { preparePdfRuntime } from "./prepare-pdf-runtime";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const nativeHostTarget = () =>
  `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${
    process.platform === "win32"
      ? "pc-windows-msvc"
      : process.platform === "darwin"
        ? "apple-darwin"
        : "unknown-linux-gnu"
  }`;

/** Both desktop hosts stage the same codec; cross builds must use the target binary. */
export async function prepareNativeContextRuntime(
  output: string,
  host: "tauri" | "electron",
  target = nativeHostTarget()
) {
  await preparePdfRuntime(output, target);
  await prepareOcrRuntime(output);
  const cross = target !== nativeHostTarget();
  const child = Bun.spawn(
    [
      "cargo",
      "build",
      "--release",
      "--locked",
      "--manifest-path",
      path.join(root, "native/knowledge-addon/Cargo.toml"),
      ...(host === "tauri" ? ["--no-default-features"] : []),
      ...(cross ? ["--target", target] : []),
    ],
    {
      cwd: root,
      env: process.env,
      stdout: "inherit",
      stderr: "inherit",
      windowsHide: true,
    }
  );
  if ((await child.exited) !== 0) throw new Error("图片运行库构建失败");
  const filename = target.includes("windows")
    ? "aiohub_knowledge_addon.dll"
    : target.includes("apple")
      ? "libaiohub_knowledge_addon.dylib"
      : "libaiohub_knowledge_addon.so";
  const targetRoot = process.env.CARGO_TARGET_DIR
    ? path.resolve(root, process.env.CARGO_TARGET_DIR)
    : path.join(root, "native/knowledge-addon/target");
  const directory = path.join(output, "native-runtime");
  await mkdir(directory, { recursive: true });
  await copyFile(
    path.join(targetRoot, ...(cross ? [target] : []), "release", filename),
    path.join(directory, "knowledge-addon.node")
  );
}
