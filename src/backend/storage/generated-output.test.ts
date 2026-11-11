// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  outputVersion,
  publishGeneratedFile,
  publishGeneratedDirectory,
} from "./generated-output";
let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-generated-output-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  const resolved = path.resolve(root);
  if (
    path.dirname(resolved) !== path.resolve(os.tmpdir()) ||
    !path.basename(resolved).startsWith("aio-generated-output-")
  )
    throw Error("unexpected test directory");
  await fs.rm(resolved, { recursive: true, force: true });
});
// Protects the export contract at the actual publication boundary, independent of formatter implementations.
it("preserves a target edited during staging and cleans only its temporary file", async () => {
  const target = path.join(root, "saved.md");
  await fs.writeFile(target, "original");
  const expected = outputVersion(await fs.stat(target));
  let checks = 0;
  await expect(
    publishGeneratedFile(
      target,
      Buffer.from("generated"),
      expected,
      async () => {
        if (++checks === 2) await fs.writeFile(target, "external content");
      },
      new AbortController().signal
    )
  ).rejects.toMatchObject({ code: "EXPORT_TARGET_CHANGED" });
  expect(await fs.readFile(target, "utf8")).toBe("external content");
  expect(await fs.readdir(root)).toEqual(["saved.md"]);
});
it("cleans failed folder staging while leaving the destination unpublished and existing files intact", async () => {
  const target = path.join(root, "bundle");
  await fs.writeFile(path.join(root, "existing.txt"), "keep");
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (source, destination) => {
    if (String(destination) === target)
      throw Object.assign(Error("sharing violation"), { code: "EBUSY" });
    return rename(source, destination);
  });
  await expect(
    publishGeneratedDirectory(
      target,
      new Map([["assets/a.txt", Buffer.from("new")]]),
      async () => {},
      new AbortController().signal
    )
  ).rejects.toThrow("sharing violation");
  expect(await fs.readdir(root)).toEqual(["existing.txt"]);
  expect(await fs.readFile(path.join(root, "existing.txt"), "utf8")).toBe(
    "keep"
  );
});
