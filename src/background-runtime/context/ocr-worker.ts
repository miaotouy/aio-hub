// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createWorker, createScheduler } from "tesseract.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.dirname(fileURLToPath(import.meta.url));
async function main() {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    total += chunk.length;
    if (total > 96 * 1024 * 1024) throw new Error("OCR input limit");
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    language: string;
    concurrency: number;
    images: string[];
  };
  if (
    !/^[A-Za-z0-9_]+(?:\+[A-Za-z0-9_]+)*$/.test(input.language) ||
    !Number.isInteger(input.concurrency) ||
    input.concurrency < 1 ||
    input.concurrency > 4 ||
    !Array.isArray(input.images) ||
    input.images.length > 64 ||
    input.images.some(
      (image) => typeof image !== "string" || image.length > 44 * 1024 * 1024
    )
  )
    throw new Error("OCR input invalid");
  const scheduler = createScheduler();
  try {
    const workers = await Promise.all(
      Array.from(
        {
          length: Math.min(input.concurrency, Math.max(1, input.images.length)),
        },
        async () => {
          const worker = await createWorker(input.language, 1, {
            workerPath: path.join(root, "tesseract-thread.cjs"),
            langPath: path.join(root, "languages"),
            cacheMethod: "none",
            logger: () => {},
          });
          scheduler.addWorker(worker);
          return worker;
        }
      )
    );
    if (!workers.length) throw new Error("OCR workers unavailable");
    const result = await Promise.all(
      input.images.map(async (image) => {
        try {
          const value = await scheduler.addJob(
            "recognize",
            Buffer.from(image, "base64")
          );
          return {
            text: value.data.text.trim(),
            confidence: value.data.confidence / 100,
          };
        } catch {
          return { error: "图片识别失败，请检查图片格式" };
        }
      })
    );
    process.stdout.write(JSON.stringify(result));
  } finally {
    await scheduler.terminate();
  }
}
void main().catch(() => {
  process.stderr.write("OCR_RUNTIME_FAILED\n");
  process.exit(1);
});
