// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { createRequire } from "node:module";
import { cp, copyFile, mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const nativeTargets: Record<string, string> = {
  "x86_64-pc-windows-msvc": "win32-x64-msvc",
  "aarch64-pc-windows-msvc": "win32-arm64-msvc",
  "x86_64-unknown-linux-gnu": "linux-x64-gnu",
  "aarch64-unknown-linux-gnu": "linux-arm64-gnu",
  "x86_64-apple-darwin": "darwin-x64",
  "aarch64-apple-darwin": "darwin-arm64",
};
export async function preparePdfRuntime(output: string, target: string) {
  const platform = nativeTargets[target];
  if (!platform) throw Error("PDF 运行库不支持构建目标：" + target);
  const pdfRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const canvasRoot = path.dirname(
    require.resolve("@napi-rs/canvas/package.json")
  );
  const canvasRequire = createRequire(path.join(canvasRoot, "package.json"));
  let binary: string;
  try {
    binary = canvasRequire.resolve("@napi-rs/canvas-" + platform);
  } catch (cause) {
    throw new Error(
      `缺少 PDF 构建目标 ${target} 的 @napi-rs/canvas-${platform} 运行库，请在目标平台执行 bun install 后重试`,
      { cause }
    );
  }
  const directory = path.join(output, "pdf-runtime"),
    modules = path.join(directory, "node_modules");
  const pdfOutput = path.join(modules, "pdfjs-dist"),
    canvasOutput = path.join(modules, "@napi-rs/canvas");
  await mkdir(path.join(pdfOutput, "legacy/build"), { recursive: true });
  await mkdir(canvasOutput, { recursive: true });
  for (const file of [
    "package.json",
    "LICENSE",
    "legacy/build/pdf.mjs",
    "legacy/build/pdf.worker.mjs",
  ])
    await copyFile(path.join(pdfRoot, file), path.join(pdfOutput, file));
  for (const directory of ["cmaps", "standard_fonts", "wasm", "iccs"])
    await cp(path.join(pdfRoot, directory), path.join(pdfOutput, directory), {
      recursive: true,
    });
  const pkg = JSON.parse(
    await readFile(path.join(canvasRoot, "package.json"), "utf8")
  ) as { files: string[] };
  for (const file of new Set([
    "package.json",
    "LICENSE",
    ...pkg.files.filter((file) => file.endsWith(".js")),
  ]))
    await copyFile(path.join(canvasRoot, file), path.join(canvasOutput, file));
  // Load only the requested platform's binary; the binding checks this stable local path first.
  await copyFile(binary, path.join(canvasOutput, `skia.${platform}.node`));
  const worker = await Bun.build({
    entrypoints: [
      path.join(root, "src/background-runtime/context/pdf-worker.ts"),
    ],
    outdir: directory,
    naming: "worker.mjs",
    target: "bun",
    format: "esm",
    external: ["pdfjs-dist/legacy/build/pdf.mjs", "@napi-rs/canvas"],
  });
  const sheet = await Bun.build({
    entrypoints: [
      path.join(root, "src/background-runtime/context/sticker-sheet-worker.ts"),
    ],
    outdir: directory,
    naming: "sticker-sheet.mjs",
    target: "bun",
    format: "esm",
    external: ["@napi-rs/canvas"],
  });
  if (!sheet.success)
    throw new AggregateError(sheet.logs, "拼图处理器构建失败");
  if (!worker.success)
    throw new AggregateError(worker.logs, "PDF Worker 构建失败");
  const inspection = await Bun.build({
    entrypoints: [
      path.join(
        root,
        "src/background-runtime/context/image-inspection-worker.ts"
      ),
    ],
    outdir: directory,
    naming: "image-inspection.mjs",
    target: "bun",
    format: "esm",
    external: ["@napi-rs/canvas"],
  });
  if (!inspection.success)
    throw new AggregateError(inspection.logs, "图片检视处理器构建失败");
}
