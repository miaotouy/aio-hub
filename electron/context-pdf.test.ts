// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { NodeContextPdf } from "../src/background-runtime/context/pdf";
import { computeSafeScale } from "../src/shared/pdf/rendering";
import { installPdfRuntimeFixture } from "./fixtures/pdf-runtime";
import { pdfFixture } from "./fixtures/pdf";
import { createFileOperatorTool } from "../src/backend/file-operator/runtime";
import { PDF_PAGE_SEPARATOR } from "../src/shared/pdf/text";
let root: string;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-context-pdf-"));
  await installPdfRuntimeFixture(root);
}, 30000);
afterAll(async () => {
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-context-pdf-")
  )
    throw Error("Unsafe PDF fixture cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("renders real ordered pages using deployed fonts and respects page and geometry limits", async () => {
  const renderer = new NodeContextPdf(root);
  try {
    const pages = await renderer.convert(pdfFixture(3), { maxPages: 2 });
    expect(
      pages.map(({ pageNumber, width, height }) => ({
        pageNumber,
        width,
        height,
      }))
    ).toEqual([
      { pageNumber: 1, width: 300, height: 150 },
      { pageNumber: 2, width: 300, height: 150 },
    ]);
    const colors = [];
    for (const page of pages) {
      const bitmap = createCanvas(1, 1);
      const image = await loadImage(Buffer.from(page.base64, "base64"));
      bitmap.getContext("2d").drawImage(image, 0, 0, 1, 1);
      colors.push([...bitmap.getContext("2d").getImageData(0, 0, 1, 1).data]);
    }
    expect(colors).toEqual([
      [255, 0, 0, 255],
      [0, 0, 255, 255],
    ]);
    const ratio = computeSafeScale(10000, 20000, 1.5);
    expect(Math.max(10000 * ratio, 20000 * ratio)).toBeLessThanOrEqual(4096);
    expect(10000 * 20000 * ratio * ratio).toBeLessThanOrEqual(16000000);
    await expect(
      renderer.convert(Buffer.from("damaged PDF"))
    ).rejects.toMatchObject({ name: "Error" });
  } finally {
    await renderer.shutdown();
  }
}, 30000);
it("cancels a live text child and continues an independent conversion", async () => {
  const fixture = path.join(root, "lifecycle");
  await fs.mkdir(path.join(fixture, "pdf-runtime"), { recursive: true });
  await fs.writeFile(
    path.join(fixture, "pdf-runtime/worker.mjs"),
    `import fs from 'node:fs';fs.writeFileSync(new URL('../started',import.meta.url),String(process.pid));process.stdin.resume();setInterval(()=>{},1000);`
  );
  const slow = new NodeContextPdf(fixture),
    other = new NodeContextPdf(root),
    abort = new AbortController();
  const pending = slow.extractText(pdfFixture(), { signal: abort.signal });
  const check = expect(pending).rejects.toThrow("stop PDF");
  let pid = 0;
  try {
    await vi.waitFor(async () => {
      pid = Number(await fs.readFile(path.join(fixture, "started"), "utf8"));
      expect(alive(pid)).toBe(true);
    });
    expect((await other.convert(pdfFixture(1))).length).toBe(1);
    abort.abort(Error("stop PDF"));
    await check;
    expect(alive(pid)).toBe(false);
    await expect(
      slow.extractText(pdfFixture(), { signal: abort.signal })
    ).rejects.toThrow("stop PDF");
  } finally {
    abort.abort();
    await Promise.all([slow.shutdown(), other.shutdown()]);
  }
}, 30000);
it("reclaims the real PDF child when its Bun owner is terminated", async () => {
  const bundle = path.join(root, "owner.cjs");
  await promisify(execFile)(
    "bun",
    [
      "build",
      "electron/fixtures/context-pdf-owner.ts",
      "--target=bun",
      "--format=cjs",
      "--outfile",
      bundle,
    ],
    { windowsHide: true, timeout: 30000 }
  );
  const owner = spawn("bun", [bundle, root], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const exit = new Promise<void>((resolve) =>
    owner.once("close", () => resolve())
  );
  let pid = 0;
  try {
    pid = await new Promise<number>((resolve, reject) => {
      owner.stdout.once("data", (chunk) => {
        try {
          resolve(JSON.parse(chunk.toString()).pid);
        } catch (error) {
          reject(error);
        }
      });
      owner.once("error", reject);
    });
    expect(alive(pid)).toBe(true);
    owner.kill();
    await exit;
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10000 });
  } finally {
    owner.kill();
    await exit;
    if (pid && alive(pid)) process.kill(pid);
  }
}, 30000);

it("extracts full ordered text past the image preview limit and rejects page truncation", async () => {
  const parser = new NodeContextPdf(root);
  try {
    const document = await parser.extractText(pdfFixture(52));
    expect(document.pageCount).toBe(52);
    expect(document.text.split(PDF_PAGE_SEPARATOR)).toEqual(
      Array.from({ length: 52 }, (_, index) => "Page " + (index + 1))
    );
    const sampled = await parser.extractText(pdfFixture(52), {
      maxPages: 12,
      sample: true,
    });
    expect(sampled.pageCount).toBe(52);
    expect(sampled.text.split(PDF_PAGE_SEPARATOR)).toEqual(
      Array.from({ length: 12 }, (_, index) => {
        const n = 1 + Math.floor((index * 51) / 11);
        return "第 " + n + " 页：\nPage " + n;
      })
    );
    await expect(
      parser.extractText(pdfFixture(3), { maxPages: 2 })
    ).rejects.toThrow("页数");
    await expect(
      parser.extractText(Buffer.from("damaged PDF"))
    ).rejects.toThrow("是否完整");
  } finally {
    await parser.shutdown();
  }
}, 30000);
it("reads PDF text and literal line ranges through the file tool using the shared PDF owner", async () => {
  const parser = new NodeContextPdf(root),
    filename = path.join(root, "file-tool.pdf");
  await fs.writeFile(filename, pdfFixture(3));
  const service = createFileOperatorTool(root, {
    loadPolicy: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [root],
      blackListRules: [],
    }),
    extractPdfText: (bytes, signal) => parser.extractText(bytes, { signal }),
  });
  try {
    const result = await service.methods
      .find((method) => method.metadata.name === "read_file")!
      .invoke(
        { path: filename, startLine: 3, endLine: 5 },
        {
          signal: new AbortController().signal,
          taskId: "pdf-file",
          settings: {},
          reportProgress() {},
          requestApproval: async () => {
            throw Error("Unexpected approval");
          },
        }
      );
    expect(result).toMatchObject({
      success: true,
      data: {
        content: "Page 2" + PDF_PAGE_SEPARATOR + "Page 3",
        pageCount: 3,
        lineRange: {
          startLine: 3,
          endLine: 5,
          totalLines: 5,
          returnedLines: 3,
        },
      },
    });
  } finally {
    await parser.shutdown();
  }
}, 30000);
