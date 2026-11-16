// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ColorPicker } from "./color-picker";
import type { AnalyzeItemResult } from "../src/tools/color-picker/batchColorOrganizer";
interface Progress {
  scanId?: string;
  taskId?: string;
  completedCount?: number;
  batchResults?: AnalyzeItemResult[];
  done: boolean;
  cancelled: boolean;
}
interface ArchiveResult {
  successCount: number;
  renamedCount: number;
  sourceNotFoundCount: number;
  failedCount: number;
  details: { targetPath: string }[];
}
let root: string, host: ColorPicker;
let events: { owner: number; event: string; payload: Progress }[];
const call = (command: string, args: Record<string, unknown>, owner = 1) =>
  host.run(owner, command, args);
function pixelBmp(r: number, g: number, b: number) {
  const bytes = Buffer.alloc(58);
  bytes.write("BM");
  bytes.writeUInt32LE(58, 2);
  bytes.writeUInt32LE(54, 10);
  bytes.writeUInt32LE(40, 14);
  bytes.writeInt32LE(1, 18);
  bytes.writeInt32LE(1, 22);
  bytes.writeUInt16LE(1, 26);
  bytes.writeUInt16LE(24, 28);
  bytes[54] = b;
  bytes[55] = g;
  bytes[56] = r;
  return bytes;
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-color-"));
  events = [];
  host = new ColorPicker(
    process.env.AIO_FILE_METADATA_RUNTIME_ROOT!,
    (owner, event, payload) =>
      events.push({ owner, event, payload: payload as Progress })
  );
});
afterEach(async () => {
  host.shutdown();
  await fs.rm(root, { recursive: true, force: true });
});
it("scans explicit roots and bounded depths with extension normalization and no linked-directory recursion", async () => {
  await fs.mkdir(path.join(root, "nested/deeper"), { recursive: true });
  await fs.writeFile(path.join(root, "red.BMP"), pixelBmp(255, 0, 0));
  await fs.writeFile(
    path.join(root, "nested/blue.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="blue"/></svg>'
  );
  await fs.writeFile(path.join(root, "nested/deeper/skip.png"), "skip");
  await fs.symlink(
    path.join(root, "nested"),
    path.join(root, "linked"),
    process.platform === "win32" ? "junction" : "dir"
  );
  const results = (await call("color_picker_scan_images", {
    request: {
      scanId: "scan",
      roots: [root, path.join(root, "red.BMP")],
      extensions: [".BMP", "SVG"],
      maxDepth: 1,
    },
  })) as { path: string; extension: string; size: number }[];
  expect(results.map((x) => x.path).sort()).toEqual(
    [path.join(root, "red.BMP"), path.join(root, "nested/blue.svg")].sort()
  );
  expect(results.find((x) => x.extension === "bmp")?.size).toBe(58);
  expect(events.at(-1)).toMatchObject({
    owner: 1,
    event: "color_picker_batch_progress",
    payload: {
      scanId: "scan",
      discoveredCount: 2,
      done: true,
      cancelled: false,
    },
  });
});
it("analyzes raster and SVG colors, streams every item once and reports decoding failures", async () => {
  const red = path.join(root, "red.bmp"),
    blue = path.join(root, "blue.svg"),
    bad = path.join(root, "bad.png");
  await fs.writeFile(red, pixelBmp(255, 0, 0));
  await fs.writeFile(
    blue,
    '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#0000ff"/></svg>'
  );
  await fs.writeFile(bad, "bad");
  const results = (await call("color_picker_analyze_images", {
    request: { taskId: "colors", paths: [red, blue, bad] },
  })) as AnalyzeItemResult[];
  expect(results[0]).toMatchObject({
    status: "success",
    averageColor: "#ff0000",
    dominantColor: "#ff0000",
    vibrantColor: "#ff0000",
    luminance: 0.2126,
  });
  expect(results[1]).toMatchObject({
    status: "success",
    averageColor: "#0000ff",
    dominantColor: "#0000ff",
  });
  expect(results[2]).toMatchObject({
    status: "failed",
    error: expect.any(String),
  });
  expect(
    events
      .flatMap((e) => e.payload.batchResults ?? [])
      .map((x: AnalyzeItemResult) => x.path)
      .sort()
  ).toEqual([red, blue, bad].sort());
  const counts = events.map((e) => e.payload.completedCount ?? 0);
  expect(counts).toEqual([...counts].sort((a, b) => a - b));
  expect(events.at(-1)?.payload).toMatchObject({
    taskId: "colors",
    completedCount: 3,
    done: true,
    cancelled: false,
  });
});
it("isolates equal public task IDs across windows, honors immediate cancellation and drains the final event", async () => {
  const paths = Array.from({ length: 10000 }, (_, i) =>
    path.join(root, i + ".png")
  );
  const first = call("color_picker_analyze_images", {
    request: { taskId: "same", paths },
  });
  const peer = call(
    "color_picker_analyze_images",
    { request: { taskId: "same", paths: paths.slice(0, 200) } },
    2
  );
  await call("color_picker_cancel_analyze", { taskId: "same" });
  await Promise.all([first, peer]);
  expect(events.filter((e) => e.owner === 1).at(-1)?.payload).toMatchObject({
    taskId: "same",
    done: true,
    cancelled: true,
  });
  expect(events.filter((e) => e.owner === 2).at(-1)?.payload).toMatchObject({
    taskId: "same",
    completedCount: 200,
    done: true,
    cancelled: false,
  });
  const scan = call("color_picker_scan_images", {
    request: { scanId: "cancel", roots: paths, maxDepth: 0 },
  });
  await call("color_picker_cancel_scan", { scanId: "cancel" });
  expect(await scan).toEqual([]);
  expect(events.at(-1)?.payload).toMatchObject({
    scanId: "cancel",
    cancelled: true,
    done: true,
  });
});
it("revokes page progress on navigation and permits a fresh task with the same ID", async () => {
  const request = {
    taskId: "reload",
    paths: Array.from({ length: 200 }, (_, i) => path.join(root, i + ".png")),
  };
  const pending = call("color_picker_analyze_images", { request });
  host.disposeOwner(1);
  await pending;
  expect(events).toEqual([]);
  await call("color_picker_analyze_images", {
    request: { ...request, paths: [] },
  });
  expect(events.at(-1)?.payload).toMatchObject({
    taskId: "reload",
    done: true,
  });
});
it("checks disk space and organizes copies with collision renaming, source errors and group validation", async () => {
  const source = path.join(root, "source.bmp"),
    targetDirectory = path.join(root, "organized");
  await fs.writeFile(source, pixelBmp(255, 0, 0));
  const disk = (await call("color_picker_check_disk_space", {
    targetDirectory,
    requiredBytes: 1,
  })) as { available: number; sufficient: boolean };
  expect(disk.available).toBeGreaterThan(1);
  expect(disk.sufficient).toBe(true);
  const item = {
    sourcePath: source,
    fileName: "image.bmp",
    colorFamily: "红色",
    brightnessLevel: "偏暗",
  };
  const request = {
    items: [
      item,
      item,
      { ...item, sourcePath: path.join(root, "missing.bmp") },
      { ...item, colorFamily: "../escape" },
    ],
    targetDirectory,
    mode: "copy",
    structure: "color_and_brightness",
  };
  const result = (await call("color_picker_organize_images", {
    request,
  })) as ArchiveResult;
  expect(result).toMatchObject({
    successCount: 2,
    renamedCount: 1,
    sourceNotFoundCount: 1,
    failedCount: 1,
  });
  expect(
    await fs.readFile(path.join(targetDirectory, "红色/偏暗/image.bmp"))
  ).toEqual(await fs.readFile(source));
  expect(
    await fs.readFile(path.join(targetDirectory, "红色/偏暗/image (1).bmp"))
  ).toEqual(await fs.readFile(source));
});
it("checks symlink permissions, cleans probes and produces a usable link when supported", async () => {
  const testDirectory = path.join(root, "links"),
    source = path.join(root, "image.bmp");
  await fs.writeFile(source, pixelBmp(0, 255, 0));
  let supported = false;
  try {
    supported = (await call("color_picker_check_symlink_permission", {
      testDirectory,
    })) as boolean;
  } catch (error) {
    expect(String(error)).toMatch(/1314|privilege|权限/i);
  }
  expect(await fs.readdir(testDirectory)).toEqual([]);
  if (!supported) return;
  const result = (await call("color_picker_organize_images", {
    request: {
      items: [
        {
          sourcePath: source,
          fileName: "linked.bmp",
          colorFamily: "绿色",
          brightnessLevel: "明亮",
        },
      ],
      targetDirectory: testDirectory,
      mode: "symlink",
      structure: "color_only",
    },
  })) as ArchiveResult;
  expect(result.successCount).toBe(1);
  expect((await fs.lstat(result.details[0].targetPath)).isSymbolicLink()).toBe(
    true
  );
  expect(await fs.readFile(result.details[0].targetPath)).toEqual(
    await fs.readFile(source)
  );
});
