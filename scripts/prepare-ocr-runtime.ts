// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import { cp, copyFile, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Both hosts ship the same offline WASM engine and the existing bundled language files. */
export async function prepareOcrRuntime(output: string) {
  const directory = path.join(output, "ocr-runtime");
  await mkdir(directory, { recursive: true });
  const tesseract = path.dirname(require.resolve("tesseract.js/package.json"));
  const core = path.dirname(
    createRequire(path.join(tesseract, "package.json")).resolve(
      "tesseract.js-core/package.json"
    )
  );
  const modules = path.join(directory, "node_modules/tesseract.js-core");
  await mkdir(modules, { recursive: true });
  for (const file of await readdir(core)) {
    if (
      file.endsWith(".js") ||
      file.endsWith(".wasm") ||
      file === "package.json" ||
      file.startsWith("LICENSE")
    )
      await copyFile(path.join(core, file), path.join(modules, file));
  }
  await cp(
    path.join(root, "public/tesseract-lang"),
    path.join(directory, "languages"),
    { recursive: true }
  );
  for (const [entry, naming] of [
    [
      path.join(root, "src/background-runtime/context/ocr-worker.ts"),
      "worker.mjs",
    ],
    [
      path.join(tesseract, "src/worker-script/node/index.js"),
      "tesseract-thread.cjs",
    ],
  ]) {
    const worker = await Bun.build({
      entrypoints: [entry],
      outdir: directory,
      naming,
      target: "node",
      format: naming.endsWith(".mjs") ? "esm" : "cjs",
      external: ["tesseract.js-core/*"],
    });
    if (!worker.success)
      throw new AggregateError(worker.logs, "OCR Worker 构建失败");
  }
}
