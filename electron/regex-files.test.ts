// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { regexFileCommand } from "./regex-files";
const call = (command: string, args: Record<string, unknown>) =>
  regexFileCommand(process.env.AIO_FILE_METADATA_RUNTIME_ROOT!, command, args);
let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-regex-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
it("validates Rust flags and rejects lookarounds and backreferences", async () => {
  expect(
    await call("validate_regex_pattern", { regex: "/中文/g" })
  ).toMatchObject({ isValid: true, parsedPattern: "中文", parsedFlags: "m" });
  expect(
    await call("validate_regex_pattern", { regex: "/a/imsxU" })
  ).toMatchObject({ isValid: true, parsedFlags: "imsxU" });
  for (const regex of ["(?=a)", "(a)\\1", "/a/y", "["])
    expect(await call("validate_regex_pattern", { regex })).toMatchObject({
      isValid: false,
      errorMessage: expect.any(String),
    });
});
it("applies ordered capture replacements recursively, preserves source and reports per-file decode failures", async () => {
  const input = path.join(root, "input"),
    output = path.join(root, "output");
  await fs.mkdir(path.join(input, "nested"), { recursive: true });
  await fs.writeFile(path.join(input, "one.md"), "Hello 12\nHello 34");
  await fs.writeFile(path.join(input, "nested/two.log"), "Hello 56");
  await fs.writeFile(path.join(input, "bad.bin"), new Uint8Array([255, 254]));
  const result = await call("process_files_with_regex", {
    filePaths: [input],
    outputDir: output,
    forceTxt: true,
    filenameSuffix: "_done",
    rules: [
      {
        regex: "/hello (\\d+)/gi",
        replacement: "中文-$1",
        name: "捕获",
        preset_name: "测试",
      },
      { regex: "中文-", replacement: "结果:" },
      { regex: "(?=unsupported)", replacement: "" },
    ],
  });
  expect(result).toMatchObject({
    success_count: 2,
    error_count: 1,
    total_matches: 6,
    errors: { [path.join(input, "bad.bin")]: expect.any(String) },
  });
  expect(await fs.readFile(path.join(output, "one_done.txt"), "utf8")).toBe(
    "结果:12\n结果:34"
  );
  expect(await fs.readFile(path.join(output, "two_done.txt"), "utf8")).toBe(
    "结果:56"
  );
  expect(await fs.readFile(path.join(input, "one.md"), "utf8")).toBe(
    "Hello 12\nHello 34"
  );
});
it("rejects an entirely invalid chain and retains the original file extension by default", async () => {
  const input = path.join(root, "input.md"),
    outputDir = path.join(root, "out");
  await fs.writeFile(input, "abc");
  await expect(
    call("process_files_with_regex", {
      filePaths: [input],
      outputDir,
      rules: [{ regex: "(?=x)", replacement: "x" }],
    })
  ).rejects.toThrow("所有规则");
  expect(
    await call("process_files_with_regex", {
      filePaths: [input],
      outputDir,
      rules: [{ regex: "abc", replacement: "xyz" }],
    })
  ).toMatchObject({ success_count: 1, total_matches: 1 });
  expect(await fs.readFile(path.join(outputDir, "input.md"), "utf8")).toBe(
    "xyz"
  );
});
