// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { tempFileCommand } from "./temp-files";
let root: string;
const call = (command: string, args: Record<string, unknown>) =>
  tempFileCommand(root, command, args);
const file = {
  filename: "分块.png",
  content_base64: Buffer.from([0, 128, 255]).toString("base64"),
};
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-ocr-temp-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
it("writes unique binary resources in caller order and allows repeated cleanup", async () => {
  const paths = (await call("write_temp_files", {
    source: "ocr",
    files: [file, file],
  })) as string[];
  expect(paths).toHaveLength(2);
  expect(new Set(paths).size).toBe(2);
  for (const filename of paths) {
    expect(path.extname(filename)).toBe(".png");
    expect(await fs.readFile(filename)).toEqual(Buffer.from([0, 128, 255]));
  }
  await call("cleanup_temp_files", { paths });
  await call("cleanup_temp_files", { paths });
  expect(await fs.readdir(path.join(root, "temp/aiohub-shared/ocr"))).toEqual(
    []
  );
});
it("keeps cleanup inside its real app directory and rejects linked escapes and source traversal", async () => {
  const outside = path.join(root, "user/aiohub-shared");
  await fs.mkdir(outside, { recursive: true });
  const original = path.join(outside, "original.txt");
  await fs.writeFile(original, "keep");
  for (const source of ["../user", "ocr/../../user", outside])
    await expect(
      call("write_temp_files", { source, files: [file] })
    ).rejects.toThrow("来源");
  const shared = path.join(root, "temp/aiohub-shared");
  await fs.mkdir(shared, { recursive: true });
  const link = path.join(shared, "escape");
  await fs.symlink(
    outside,
    link,
    process.platform === "win32" ? "junction" : "dir"
  );
  const valid = (await call("write_temp_files", {
    source: "ocr",
    files: [file],
  })) as string[];
  await expect(
    call("cleanup_temp_files", {
      paths: [...valid, original, path.join(link, "original.txt")],
    })
  ).rejects.toThrow("共享临时目录");
  await expect(fs.stat(valid[0])).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readFile(original, "utf8")).toBe("keep");
  await expect(
    call("write_temp_files", { source: "escape", files: [file] })
  ).rejects.toThrow("超出");
});
it("rejects malformed base64 and cleans earlier files when a batch write fails", async () => {
  await expect(
    call("write_temp_files", {
      source: "ocr",
      files: [{ ...file, content_base64: "!!!!" }],
    })
  ).rejects.toThrow("base64");
  const original = fs.writeFile.bind(fs);
  let count = 0;
  vi.spyOn(fs, "writeFile").mockImplementation(
    async (...args: Parameters<typeof fs.writeFile>) => {
      if (++count === 2) throw new Error("disk full");
      return original(...args);
    }
  );
  await expect(
    call("write_temp_files", { source: "ocr", files: [file, file] })
  ).rejects.toThrow("disk full");
  expect(await fs.readdir(path.join(root, "temp/aiohub-shared/ocr"))).toEqual(
    []
  );
});
