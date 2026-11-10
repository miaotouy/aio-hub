// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeSafeScale,
  type PdfPageImage,
} from "../../shared/pdf/rendering";
import {
  PDF_TEXT_MAX_BYTES,
  PDF_TEXT_MAX_PAGES,
  PDF_PAGE_SEPARATOR,
} from "../../shared/pdf/text";
const MAX_INPUT_BYTES = 32 * 1024 * 1024;
const MAX_PDF_OUTPUT_BYTES = 64 * 1024 * 1024;
// The PDF library emits diagnostics via console.log; stdout is this child's protocol.
console.log = (...args: unknown[]) => console.error(...args);
async function processPdf() {
  const mode = process.argv[5] ?? "render";
  if (mode !== "render" && mode !== "text" && mode !== "sample-text")
    throw Error("PDF 处理模式无效");
  const scale = Number(process.argv[2] ?? 1.5),
    maxPages = Number(process.argv[3] ?? 50);
  if (
    !Number.isFinite(scale) ||
    scale <= 0 ||
    !Number.isInteger(maxPages) ||
    maxPages <= 0 ||
    maxPages > (mode !== "render" ? PDF_TEXT_MAX_PAGES : 50)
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
    if (mode !== "render") {
      if (mode === "text" && document.numPages > maxPages)
        throw Object.assign(Error("PDF 页数超限"), { code: "PDF_PAGE_LIMIT" });
      const texts: string[] = [];
      let bytes = 0;
      const count = Math.min(document.numPages, maxPages);
      for (let index = 0; index < count; index++) {
        const n =
          mode === "sample-text" && count > 1
            ? 1 + Math.floor((index * (document.numPages - 1)) / (count - 1))
            : index + 1;
        const page = await document.getPage(n);
        try {
          const content = await page.getTextContent();
          const body = content.items
            .filter((item) => "str" in item)
            .map((item) => (item as { str: string }).str)
            .join(" ");
          const text = mode === "sample-text" ? `第 ${n} 页：\n${body}` : body;
          bytes +=
            Buffer.byteLength(text) +
            (n > 1 ? Buffer.byteLength(PDF_PAGE_SEPARATOR) : 0);
          if (bytes > PDF_TEXT_MAX_BYTES)
            throw Object.assign(Error("PDF 文本内容过多"), {
              code: "PDF_TEXT_TOO_LARGE",
            });
          texts.push(text);
        } finally {
          page.cleanup();
        }
      }
      return {
        text: texts.join(PDF_PAGE_SEPARATOR),
        pageCount: document.numPages,
      };
    }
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
    return { pages };
  } finally {
    await task.destroy();
  }
}
void processPdf().then(
  (result) => {
    process.stdout.write(JSON.stringify({ ok: true, ...result }) + "\n");
    process.stdin.destroy();
  },
  (error) => {
    console.error("PDF processing failed", error);
    const code = [
      "PDF_OUTPUT_TOO_LARGE",
      "PDF_TEXT_TOO_LARGE",
      "PDF_PAGE_LIMIT",
    ].includes(error?.code)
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
