// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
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
  // Tesseract.js passes a boolean to its Node core loader, which currently
  // selects the full core even for OEM.LSTM_ONLY. Keep both flavors and both
  // CPU paths; the Node loaders use separate WASM files.
  const files = new Set([
    "tesseract-core.js",
    "tesseract-core.wasm",
    "tesseract-core-simd.js",
    "tesseract-core-simd.wasm",
    "tesseract-core-lstm.js",
    "tesseract-core-lstm.wasm",
    "tesseract-core-simd-lstm.js",
    "tesseract-core-simd-lstm.wasm",
    "package.json",
    ...(await readdir(core)).filter((file) => file.startsWith("LICENSE")),
  ]);
  for (const file of files)
    await copyFile(path.join(core, file), path.join(modules, file));
  for (const entry of await readdir(modules, { withFileTypes: true })) {
    if (entry.isFile() && !files.has(entry.name))
      await rm(path.join(modules, entry.name), { force: true });
  }
  const languageSource = path.join(root, "public/tesseract-lang");
  const languages = path.join(directory, "languages");
  const isLanguageFile = (entry: { isFile(): boolean; name: string }) =>
    entry.isFile() && entry.name.endsWith(".traineddata.gz");
  const languageFiles = new Set(
    (await readdir(languageSource, { withFileTypes: true }))
      .filter(isLanguageFile)
      .map((entry) => entry.name)
  );
  await mkdir(languages, { recursive: true });
  for (const file of languageFiles)
    await copyFile(path.join(languageSource, file), path.join(languages, file));
  for (const entry of await readdir(languages, { withFileTypes: true })) {
    if (isLanguageFile(entry) && !languageFiles.has(entry.name))
      await rm(path.join(languages, entry.name), { force: true });
  }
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
