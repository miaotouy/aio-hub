// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeSafeScale,
  type PdfPageImage,
} from "../../shared/pdf/rendering";
const MAX_INPUT_BYTES = 32 * 1024 * 1024;
const MAX_PDF_OUTPUT_BYTES = 64 * 1024 * 1024;
// The PDF library emits diagnostics via console.log; stdout is this child's protocol.
console.log = (...args: unknown[]) => console.error(...args);
async function render() {
  const scale = Number(process.argv[2] ?? 1.5),
    maxPages = Number(process.argv[3] ?? 50);
  if (
    !Number.isFinite(scale) ||
    scale <= 0 ||
    !Number.isInteger(maxPages) ||
    maxPages <= 0 ||
    maxPages > 50
  )
    throw Error("PDF 渲染选项无效");
  const expected = Number(process.argv[4]);
  if (
    !Number.isSafeInteger(expected) ||
    expected < 0 ||
    expected > MAX_INPUT_BYTES
  )
    throw Error("PDF 文件大小无效");
  // Keep stdin open as an owner-lifetime pipe after the framed input has arrived.
  process.stdin.on("end", () => process.exit(1));
  const input = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    if (expected === 0) {
      resolve(Buffer.alloc(0));
      return;
    }
    process.stdin.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > expected) reject(Error("PDF 输入长度无效"));
      else {
        chunks.push(chunk);
        if (size === expected) resolve(Buffer.concat(chunks));
      }
    });
    process.stdin.on("error", reject);
  });
  const canvas = await import("@napi-rs/canvas");
  const { getDocument, GlobalWorkerOptions } =
    await import("pdfjs-dist/legacy/build/pdf.mjs");
  const directory = fileURLToPath(
    new URL("./node_modules/pdfjs-dist/", import.meta.url)
  );
  GlobalWorkerOptions.workerSrc = new URL(
    "./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
    import.meta.url
  ).href;
  const task = getDocument({
    data: new Uint8Array(input),
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    cMapUrl: path.join(directory, "cmaps") + "/",
    cMapPacked: true,
    standardFontDataUrl: path.join(directory, "standard_fonts") + "/",
    wasmUrl: path.join(directory, "wasm") + "/",
    verbosity: 0,
  });
  try {
    const document = await task.promise;
    const pages: PdfPageImage[] = [];
    let outputBytes = 0;
    for (let n = 1; n <= Math.min(document.numPages, maxPages); n++) {
      const page = await document.getPage(n);
      const original = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: computeSafeScale(original.width, original.height, scale),
      });
      const bitmap = canvas.createCanvas(
        Math.max(1, Math.floor(viewport.width)),
        Math.max(1, Math.floor(viewport.height))
      );
      try {
        await page.render({
          canvas: bitmap as unknown as HTMLCanvasElement,
          canvasContext: bitmap.getContext(
            "2d"
          ) as unknown as CanvasRenderingContext2D,
          viewport,
        }).promise;
        const base64 = bitmap.toBuffer("image/png").toString("base64");
        outputBytes += base64.length;
        if (outputBytes > MAX_PDF_OUTPUT_BYTES)
          throw Object.assign(Error("PDF 页面图片过大"), {
            code: "PDF_OUTPUT_TOO_LARGE",
          });
        pages.push({
          pageNumber: n,
          base64,
          width: bitmap.width,
          height: bitmap.height,
        });
      } finally {
        page.cleanup();
        bitmap.width = 1;
        bitmap.height = 1;
      }
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
void render().then(
  (pages) => {
    process.stdout.write(JSON.stringify({ ok: true, pages }) + "\n");
    process.stdin.destroy();
  },
  (error) => {
    console.error("PDF rendering failed", error);
    const code =
      error?.code === "PDF_OUTPUT_TOO_LARGE"
        ? error.code
        : [
              "InvalidPDFException",
              "PasswordException",
              "MissingPDFException",
              "UnexpectedResponseException",
            ].includes(error?.name)
          ? "PDF_INPUT_INVALID"
          : "PDF_RENDER_FAILED";
    process.stdout.write(JSON.stringify({ ok: false, code }) + "\n");
    process.stdin.destroy();
    process.exitCode = 1;
  }
);
