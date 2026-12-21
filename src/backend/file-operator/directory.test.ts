// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createFileOperatorTool } from "./runtime";
import { FileOperatorSettingsRepository } from "./settings";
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
  method = "create_directory",
  chatSessionId?: string
) {
  return service.methods
    .find((m) => m.metadata.name === method)!
    .invoke({ path: filename }, {
      chatSessionId,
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
it.each(["default", "custom"])(
  "reads the %s workspace without creating it, then explicitly creates and retains it",
  async (kind) => {
    const workspace =
      kind === "custom"
        ? path.join(files, "work")
        : path.join(data, "workspace");
    if (kind === "custom") {
      await fs.mkdir(path.join(data, "app-settings"));
      await fs.writeFile(
        path.join(data, "app-settings/settings.json"),
        JSON.stringify({ customToolWorkDir: workspace })
      );
    }
    const reader = new ContextFilePolicyReader(data, async () => []);
    expect((await reader.load()).allowedDirectories).toEqual([workspace]);
    const service = tool(true);
    const prompt = await service.getExtraPromptContext?.(
      {},
      new AbortController().signal
    );
    expect(prompt).toContain(workspace);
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
  }
);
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

it("retains the workspace grant after a config save and applies saved block rules to real files", async () => {
  const repository = new FileOperatorSettingsRepository(data, async () => []);
  try {
    const workspace = path.join(data, "workspace");
    const privateDir = path.join(workspace, "private");
    const note = path.join(workspace, "note.txt");
    const privateNote = path.join(privateDir, "note.txt");
    const sibling = path.join(data, "workspace-other", "note.txt");
    await fs.mkdir(privateDir, { recursive: true });
    await fs.mkdir(path.dirname(sibling));
    await fs.writeFile(note, "shared notes");
    await fs.writeFile(privateNote, "private notes");
    await fs.writeFile(sibling, "outside the workspace");

    const initial = await repository.read();
    expect(initial.workspace).toBe(workspace);
    const service = tool(true);
    const read = (filename: string) =>
      call(service, filename, new AbortController().signal, "read_file");
    await expect(read(privateNote)).resolves.toMatchObject({
      data: { content: "private notes" },
    });
    await repository.save({
      operationId: crypto.randomUUID(),
      expectedRevision: initial.revision,
      config: {
        ...initial.config,
        allowedDirectories: [],
        blackListRules: [{ id: "private", path: privateDir, type: "block" }],
      },
    });

    expect((await repository.read()).config.allowedDirectories).toEqual([
      workspace,
    ]);
    await expect(read(note)).resolves.toMatchObject({
      data: { content: "shared notes" },
    });
    await expect(read(privateNote)).rejects.toThrow(/死区/);
    await expect(read(sibling)).rejects.toThrow(/白名单/);
  } finally {
    await repository.close();
  }
});

it("isolates chat files even with an application-wide grant and preserves shared access", async () => {
  const service = tool(true);
  const signal = new AbortController().signal;
  const workspace = async (id: string) => {
    const response = (await call(
      service,
      target(),
      signal,
      "get_working_directory",
      id
    )) as { data: { path: string } };
    return response.data.path;
  };
  const first = await workspace("chat/A");
  expect(await workspace("chat/A")).toEqual(first);
  expect(await workspace("chat/a")).not.toEqual(first);
  const file = path.join(first, "notes.txt");
  await fs.writeFile(file, "notes");
  await call(service, file, signal, "read_file", "chat/A");
  const broad = createFileOperatorTool(data, {
    loadPolicy: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [data],
      blackListRules: [],
    }),
  });
  tools.push(broad);
  await expect(
    call(broad, file, signal, "read_file", "chat/a")
  ).rejects.toThrow(/当前会话/);
  const shared = path.join(data, "workspace", "shared.txt");
  await fs.mkdir(path.dirname(shared), { recursive: true });
  await fs.writeFile(shared, "shared");
  await call(service, shared, signal, "read_file", "chat/a");
});
