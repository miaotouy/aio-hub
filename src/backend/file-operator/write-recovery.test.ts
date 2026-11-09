// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createFileOperatorTool } from "./runtime";
import {
  FileReplacementJournals,
  ReplacementOperation,
} from "./transfer-journal";
import type { ToolCallContext } from "../tools/types";
let root: string, files: string, data: string;
const tools: ReturnType<typeof createFileOperatorTool>[] = [];
const stores: FileReplacementJournals[] = [];
const target = () => path.join(files, "target.txt");
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-write-recovery-"))
  );
  files = path.join(root, "files");
  data = path.join(root, "app");
  await fs.mkdir(files);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const tool of tools.splice(0)) await tool.dispose?.();
  for (const store of stores.splice(0)) await store.close();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-write-recovery-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
async function invoke(
  method = "write_file",
  filename = target(),
  content = "replacement",
  signal = new AbortController().signal
) {
  const tool = createFileOperatorTool(data, {
    loadPolicy: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [files],
      blackListRules: [],
      maxFileSize: 2 * 1024 * 1024,
    }),
  });
  tools.push(tool);
  return tool.methods
    .find((entry) => entry.metadata.name === method)!
    .invoke(
      {
        path: filename,
        content,
        allowOverwrite: true,
        search: "original",
        replace: "replacement",
      },
      {
        taskId: crypto.randomUUID(),
        signal,
        settings: {},
        reportProgress() {},
        requestApproval: async () => {
          throw Error("Unexpected approval");
        },
      } satisfies ToolCallContext
    );
}
// Existing content and generated edits use the same exclusive publication contract on volumes without hardlinks.
it.each(["write_file", "append_file", "apply_diff"])(
  "publishes %s on a no-hardlink volume and keeps the expected contents",
  async (method) => {
    await fs.writeFile(target(), "original");
    vi.spyOn(fs, "link").mockRejectedValue(
      Object.assign(Error("Unsupported"), { code: "ENOTSUP" })
    );
    await invoke(method);
    expect(await fs.readFile(target(), "utf8")).toBe(
      method === "append_file" ? "originalreplacement" : "replacement"
    );
    expect(await fs.readdir(files)).toEqual(["target.txt"]);
  }
);
it.each(["write_file", "append_file"])(
  "creates nested parents for a new %s on a no-hardlink volume",
  async (method) => {
    const filename = path.join(files, "new/deep/target.txt");
    vi.spyOn(fs, "link").mockRejectedValue(
      Object.assign(Error("Unsupported"), { code: "EPERM" })
    );
    await invoke(method, filename);
    expect(await fs.readFile(filename, "utf8")).toBe("replacement");
    expect(await fs.readdir(path.dirname(filename))).toEqual(["target.txt"]);
  }
);
it("rejects an edit whose accepted target changes after content staging", async () => {
  await fs.writeFile(target(), "original");
  const remember = ReplacementOperation.prototype.remember,
    lstat = fs.lstat.bind(fs);
  let replace = false;
  vi.spyOn(ReplacementOperation.prototype, "remember").mockImplementation(
    function (this: ReplacementOperation, bucket, filename, info) {
      remember.call(this, bucket, filename, info);
      if (bucket === "staged" && info.size > 0) replace = true;
    }
  );
  vi.spyOn(fs, "lstat").mockImplementation(async (...args) => {
    if (replace && String(args[0]) === target()) {
      replace = false;
      await fs.writeFile(target(), "external edit");
    }
    return lstat(...args);
  });
  await expect(invoke("apply_diff")).rejects.toMatchObject({
    code: "FILE_CHANGED",
  });
  expect(await fs.readFile(target(), "utf8")).toBe("external edit");
  expect(await fs.readdir(files)).toEqual(["target.txt"]);
});
it("restores the original file when exclusive publication fails after displacement", async () => {
  await fs.writeFile(target(), "original");
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    if (String(from).endsWith(".tmp") && String(to) === target())
      throw Error("Injected publication failure");
    return link(from, to);
  });
  await expect(invoke("append_file")).rejects.toThrow(
    "Injected publication failure"
  );
  expect(await fs.readFile(target(), "utf8")).toBe("original");
  expect(await fs.readdir(files)).toEqual(["target.txt"]);
});
it("preserves a concurrently created target and the displaced original instead of replacing either", async () => {
  await fs.writeFile(target(), "original");
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    if (String(from).endsWith(".tmp") && String(to) === target())
      await fs.writeFile(target(), "external target");
    return link(from, to);
  });
  const error = await invoke("apply_diff").catch((error) => error);
  expect(error).toMatchObject({ code: "FILE_REPLACE_BACKUP_RETAINED" });
  expect(await fs.readFile(target(), "utf8")).toBe("external target");
  expect(
    await fs.readFile(path.join(error.details.backupPath, "previous"), "utf8")
  ).toBe("original");
});
it("withdraws a fully staged cancelled edit while preserving its original file", async () => {
  await fs.writeFile(target(), "original");
  const remember = ReplacementOperation.prototype.remember,
    controller = new AbortController();
  vi.spyOn(ReplacementOperation.prototype, "remember").mockImplementation(
    function (this: ReplacementOperation, bucket, filename, info) {
      remember.call(this, bucket, filename, info);
      if (bucket === "staged" && info.size > 0)
        controller.abort(Error("Cancelled edit"));
    }
  );
  await expect(
    invoke("write_file", target(), "replacement", controller.signal)
  ).rejects.toThrow("Cancelled edit");
  expect(await fs.readFile(target(), "utf8")).toBe("original");
  expect(await fs.readdir(files)).toEqual(["target.txt"]);
});
it("retains an unverified partial stage on disk exhaustion and preserves the original across recovery", async () => {
  await fs.writeFile(target(), "original");
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).endsWith(".tmp") && args[1] === "wx+") {
      const write = handle.write.bind(handle);
      let count = 0;
      handle.write = (async (...values: Parameters<typeof write>) => {
        if (++count === 2)
          throw Object.assign(Error("Disk full"), { code: "ENOSPC" });
        return write(...values);
      }) as typeof handle.write;
    }
    return handle;
  });
  const error = await invoke("write_file", target(), "x".repeat(600001)).catch(
    (error) => error
  );
  expect(error).toMatchObject({ code: "FILE_TRANSFER_RECOVERY_REQUIRED" });
  expect(await fs.readFile(target(), "utf8")).toBe("original");
  expect((await fs.stat(error.details.stagePath)).size).toBe(256 * 1024);
  for (const tool of tools.splice(0)) await tool.dispose?.();
  vi.restoreAllMocks();
  const store = new FileReplacementJournals(data);
  stores.push(store);
  expect((await store.recover())[0].error.code).toBe(
    "FILE_TRANSFER_RECOVERY_REQUIRED"
  );
  expect(await fs.readFile(target(), "utf8")).toBe("original");
  expect((await fs.stat(error.details.stagePath)).size).toBe(256 * 1024);
});
it("handles short stage writes without truncating generated content", async () => {
  const open = fs.open.bind(fs),
    content = "generated内容".repeat(30001);
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).endsWith(".tmp") && args[1] === "wx+") {
      const write = handle.write.bind(handle);
      handle.write = ((
        bytes: Uint8Array,
        offset: number,
        length: number,
        position: number
      ) =>
        write(
          bytes,
          offset,
          Math.min(length, 7777),
          position
        )) as typeof handle.write;
    }
    return handle;
  });
  await invoke("write_file", target(), content);
  expect(await fs.readFile(target(), "utf8")).toBe(content);
});

// A complete write call does not prove the stage stayed intact: its contents must match before touching the original.
it("retains an externally corrupted stage instead of publishing it over the accepted original", async () => {
  await fs.writeFile(target(), "original");
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).endsWith(".tmp") && args[1] === "wx+") {
      const write = handle.write.bind(handle);
      handle.write = (async (...values: Parameters<typeof write>) => {
        const result = await write(...values);
        await fs.writeFile(String(args[0]), "foreign edit");
        return result;
      }) as typeof handle.write;
    }
    return handle;
  });
  const error = await invoke().catch((error) => error);
  expect(error).toMatchObject({ code: "FILE_TRANSFER_RECOVERY_REQUIRED" });
  expect(await fs.readFile(target(), "utf8")).toBe("original");
  expect(await fs.readFile(error.details.stagePath, "utf8")).toBe(
    "foreign edit"
  );
});
