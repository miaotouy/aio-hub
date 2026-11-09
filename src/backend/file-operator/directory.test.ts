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
import { ContextFilePolicyReader } from "../../background-runtime/host/context-file-policy";
import type { ToolCallContext } from "../tools/types";
let root: string, files: string, data: string;
const tools: ReturnType<typeof createFileOperatorTool>[] = [];
const stores: FileReplacementJournals[] = [];
const target = () => path.join(files, "new", "deep", "directory");
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-directory-lifecycle-"))
  );
  files = path.join(root, "files");
  data = path.join(root, "app");
  await fs.mkdir(files);
  await fs.mkdir(data);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const tool of tools.splice(0)) await tool.dispose?.();
  for (const store of stores.splice(0)) await store.close();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-directory-lifecycle-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
function tool(defaultPolicy = false) {
  const value = createFileOperatorTool(
    data,
    defaultPolicy
      ? {}
      : {
          loadPolicy: async () => ({
            sandboxMode: "whitelist",
            allowedDirectories: [files],
            blackListRules: [],
            maxFileSize: 1048576,
          }),
        }
  );
  tools.push(value);
  return value;
}
async function call(
  service = tool(),
  filename = target(),
  signal = new AbortController().signal,
  method = "create_directory"
) {
  return service.methods
    .find((m) => m.metadata.name === method)!
    .invoke({ path: filename }, {
      taskId: crypto.randomUUID(),
      signal,
      settings: {},
      reportProgress() {},
      requestApproval: async () => {
        throw Error("Unexpected approval");
      },
    } satisfies ToolCallContext);
}
// Protect public recursive creation, idempotence and persisted contents; failure assertions target owned empty-only rollback.
it("creates the whole directory chain and preserves existing contents across repeated calls and service restarts", async () => {
  await call();
  await fs.writeFile(path.join(target(), "kept.txt"), "keep");
  await call();
  for (const service of tools.splice(0)) await service.dispose?.();
  await call();
  expect(await fs.readFile(path.join(target(), "kept.txt"), "utf8")).toBe(
    "keep"
  );
  expect(await fs.readdir(path.dirname(target()))).toEqual(["directory"]);
});
it("rejects a file in place of the requested directory without altering it", async () => {
  await fs.writeFile(path.join(files, "file"), "keep");
  await expect(call(tool(), path.join(files, "file"))).rejects.toMatchObject({
    code: "FILE_PATH_CHANGED",
  });
  expect(await fs.readFile(path.join(files, "file"), "utf8")).toBe("keep");
});
it("accepts the durable creation intent before the first mkdir", async () => {
  vi.spyOn(FileReplacementJournals.prototype, "begin").mockRejectedValue(
    Error("Journal unavailable")
  );
  await expect(call()).rejects.toThrow("Journal unavailable");
  expect(await fs.readdir(files)).toEqual([]);
});
it("rolls back recorded empty directories after a later mkdir fails", async () => {
  const mkdir = fs.mkdir.bind(fs);
  vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
    if (String(args[0]) === path.join(files, "new/deep"))
      throw Error("Creation denied");
    return mkdir(...args);
  });
  await expect(call()).rejects.toThrow("Creation denied");
  expect(await fs.readdir(files)).toEqual([]);
});
it("withdraws recorded empty directories when creation is cancelled", async () => {
  const controller = new AbortController(),
    remember = ReplacementOperation.prototype.remember;
  vi.spyOn(ReplacementOperation.prototype, "remember").mockImplementation(
    function (this: ReplacementOperation, bucket, filename, info) {
      remember.call(this, bucket, filename, info);
      if (bucket === "parents") controller.abort(Error("Cancelled creation"));
    }
  );
  await expect(call(tool(), target(), controller.signal)).rejects.toThrow(
    "Cancelled creation"
  );
  expect(await fs.readdir(files)).toEqual([]);
});
it("keeps externally added contents and returns concrete creation paths when rollback cannot remove a directory", async () => {
  const mkdir = fs.mkdir.bind(fs);
  vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
    if (String(args[0]) === path.join(files, "new/deep")) {
      await fs.writeFile(path.join(files, "new/foreign.txt"), "external");
      throw Error("Stop creation");
    }
    return mkdir(...args);
  });
  const error = await call().catch((error) => error);
  expect(error).toMatchObject({
    code: "FILE_TRANSFER_RECOVERY_REQUIRED",
    details: {
      targetPath: target(),
      parentPaths: [
        path.join(files, "new"),
        path.join(files, "new/deep"),
        target(),
      ],
    },
  });
  expect(await fs.readFile(path.join(files, "new/foreign.txt"), "utf8")).toBe(
    "external"
  );
});
it("uses live ownership to withdraw an empty directory if its creation checkpoint fails", async () => {
  const remember = ReplacementOperation.prototype.remember;
  vi.spyOn(ReplacementOperation.prototype, "remember").mockImplementation(
    function (this: ReplacementOperation, bucket, filename, info) {
      if (bucket === "parents") throw Error("Checkpoint failed");
      remember.call(this, bucket, filename, info);
    }
  );
  // The in-memory creator still knows this directory, so live rollback can withdraw it safely.
  await expect(call()).rejects.toThrow("Checkpoint failed");
  expect(await fs.readdir(files)).toEqual([]);
});
it("reserves an unfinished creation chain across independent owners", async () => {
  const first = tool(),
    second = tool(),
    mkdir = fs.mkdir.bind(fs);
  let checked = false;
  vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
    if (!checked && String(args[0]) === path.join(files, "new")) {
      checked = true;
      await expect(
        call(second, path.join(files, "new/other"))
      ).rejects.toMatchObject({ code: "FILE_TRANSFER_ACTIVE" });
    }
    return mkdir(...args);
  });
  await call(first);
  expect(checked).toBe(true);
  expect(await fs.readdir(path.join(files, "new"))).toEqual(["deep"]);
});
it("reads policy and Agent context without creating a workspace, then explicitly creates and retains it", async () => {
  const reader = new ContextFilePolicyReader(data, async () => []),
    workspace = path.join(data, "workspace");
  expect((await reader.load()).allowedDirectories).toEqual([workspace]);
  const service = tool(true);
  await service.getExtraPromptContext?.({}, new AbortController().signal);
  await expect(fs.stat(workspace)).rejects.toMatchObject({ code: "ENOENT" });
  await call(
    service,
    workspace,
    new AbortController().signal,
    "get_working_directory"
  );
  await fs.writeFile(path.join(workspace, "kept.txt"), "persistent");
  for (const value of tools.splice(0)) await value.dispose?.();
  await call(
    tool(true),
    workspace,
    new AbortController().signal,
    "get_working_directory"
  );
  expect(await fs.readFile(path.join(workspace, "kept.txt"), "utf8")).toBe(
    "persistent"
  );
});
it("honors a blocked workspace before any creation", async () => {
  await fs.mkdir(path.join(data, "aio-file-operator"));
  await fs.writeFile(
    path.join(data, "aio-file-operator/config.json"),
    JSON.stringify({
      blackListRules: [{ path: path.join(data, "workspace"), type: "block" }],
    })
  );
  await expect(
    call(
      tool(true),
      target(),
      new AbortController().signal,
      "get_working_directory"
    )
  ).rejects.toThrow();
  await expect(fs.stat(path.join(data, "workspace"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});
