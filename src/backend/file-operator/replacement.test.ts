// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createFileOperatorTool } from "./runtime";
import type { ToolCallContext } from "../tools/types";
import type { ContextFilePolicy } from "../../background-runtime/host/context-file-policy";

let root: string, appRoot: string, policy: ContextFilePolicy;
const file = (name: string) => path.join(root, name);
async function write(name: string, value: string) {
  await fs.mkdir(path.dirname(file(name)), { recursive: true });
  await fs.writeFile(file(name), value);
}
async function read(name: string) {
  return fs.readFile(file(name), "utf8");
}
async function invoke(
  method = "move_file",
  allowOverwrite = true,
  signal = new AbortController().signal
) {
  const tool = createFileOperatorTool(appRoot, {
    loadPolicy: async () => structuredClone(policy),
  });
  try {
    return await tool.methods
      .find((item) => item.metadata.name === method)!
      .invoke(
        {
          sourcePath: file("source"),
          targetPath: file("target"),
          allowOverwrite,
        },
        {
          signal,
          taskId: crypto.randomUUID(),
          settings: {},
          reportProgress() {},
          requestApproval: async () => {
            throw Error("unexpected approval");
          },
        } satisfies ToolCallContext
      );
  } finally {
    await tool.dispose?.();
  }
}
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-directory-replace-"))
  );
  appRoot = await fs.mkdtemp(path.join(os.tmpdir(), "aio-replacement-app-"));
  policy = {
    sandboxMode: "whitelist",
    allowedDirectories: [root],
    blackListRules: [],
    maxFileSize: 1024 * 1024,
  };
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(appRoot, { recursive: true, force: true });
});

// Public contracts: replace the complete target, preserve the move source until commit,
// and leave both old and concurrent data recoverable after a failed publication.
it.each(["copy_file", "move_file"])(
  "%s replaces an existing directory rather than merging obsolete descendants",
  async (method) => {
    await write("source/nested/new.txt", "new contents");
    await write("target/nested/obsolete.txt", "old contents");
    await write("target/old.txt", "old root file");
    await invoke(method);
    expect(await read("target/nested/new.txt")).toBe("new contents");
    expect(await fs.readdir(file("target"))).toEqual(["nested"]);
    expect(await fs.readdir(file("target/nested"))).toEqual(["new.txt"]);
    expect((await fs.readdir(root)).sort()).toEqual(
      method === "move_file" ? ["target"] : ["source", "target"]
    );
  }
);
it.each(["copy_file", "move_file"])(
  "%s rejects hardlink aliases before replacing either entry",
  async (method) => {
    await write("source", "keep original body");
    await fs.link(file("source"), file("target"));
    const before = await fs.stat(file("source"), { bigint: true });
    await expect(invoke(method)).rejects.toMatchObject({
      code: "FILE_PATH_CONFLICT",
    });
    for (const name of ["source", "target"]) {
      expect(await read(name)).toBe("keep original body");
      const after = await fs.stat(file(name), { bigint: true });
      expect([after.dev, after.ino, after.nlink]).toEqual([
        before.dev,
        before.ino,
        before.nlink,
      ]);
    }
    expect((await fs.readdir(root)).sort()).toEqual(["source", "target"]);
  }
);
it.each(["directory-to-file", "file-to-directory"])(
  "supports whole-path replacement for %s",
  async (direction) => {
    if (direction === "directory-to-file") {
      await write("source/new.txt", "new");
      await write("target", "old");
    } else {
      await write("source", "new");
      await write("target/old.txt", "old");
    }
    await invoke();
    expect(
      await read(
        direction === "directory-to-file" ? "target/new.txt" : "target"
      )
    ).toBe("new");
    expect(await fs.readdir(root)).toEqual(["target"]);
  }
);
it("checks a planned directory descendant rule before replacing an existing file", async () => {
  await write("source/new.txt", "keep source child");
  await write("target", "keep old file");
  policy.blackListRules = [{ path: file("target/new.txt"), type: "block" }];
  await expect(invoke()).rejects.toThrow("死区");
  expect(await read("target")).toBe("keep old file");
  expect(await read("source/new.txt")).toBe("keep source child");
  expect((await fs.readdir(root)).sort()).toEqual(["source", "target"]);
});
it("applies saved overwrite policy and every old descendant's access rule before displacing a target", async () => {
  await write("source/new.txt", "new");
  await write("target/private/old.txt", "old");
  await expect(invoke("copy_file", false)).rejects.toMatchObject({
    code: "FILE_EXISTS",
  });
  policy.overwritePolicy = "never";
  await expect(invoke("move_file", true)).rejects.toMatchObject({
    code: "FILE_EXISTS",
  });
  policy.overwritePolicy = "always";
  policy.blackListRules = [{ path: file("target/private"), type: "block" }];
  await expect(invoke("move_file", false)).rejects.toThrow("死区");
  expect(await read("target/private/old.txt")).toBe("old");
  expect((await fs.readdir(root)).sort()).toEqual(["source", "target"]);
  policy.blackListRules = [];
  await invoke("copy_file", false);
  expect(await read("target/new.txt")).toBe("new");
});
it("detects edits to old descendants after preflight and leaves the complete original target in place", async () => {
  await write("source/new.txt", "new");
  await write("target/old.txt", "old");
  const copy = fs.copyFile.bind(fs);
  vi.spyOn(fs, "copyFile").mockImplementation(async (...args) => {
    await copy(...args);
    await write("target/old.txt", "new external edit");
  });
  await expect(invoke()).rejects.toMatchObject({ code: "FILE_CHANGED" });
  expect(await read("target/old.txt")).toBe("new external edit");
  expect(await read("source/new.txt")).toBe("new");
  expect((await fs.readdir(root)).sort()).toEqual(["source", "target"]);
});
it("restores the entire old directory when new descendants fail to publish", async () => {
  await write("source/a.txt", "first");
  await write("source/b.txt", "second");
  await write("target/nested/old.txt", "old");
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    if (String(to) === file("target/b.txt"))
      throw Object.assign(Error("disk publication failure"), { code: "EIO" });
    await link(from, to);
  });
  await expect(invoke()).rejects.toMatchObject({ code: "EIO" });
  expect(await read("target/nested/old.txt")).toBe("old");
  expect(await fs.readdir(file("target"))).toEqual(["nested"]);
  expect(await read("source/a.txt")).toBe("first");
  expect((await fs.readdir(root)).sort()).toEqual(["source", "target"]);
});
it("finishes compensating a cancelled replacement independently of the cancelled request", async () => {
  await write("source/new.txt", "new");
  await write("target/old.txt", "old");
  const controller = new AbortController(),
    rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    await rename(from, to);
    if (String(from) === file("target")) controller.abort();
  });
  await expect(
    invoke("move_file", true, controller.signal)
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(await read("target/old.txt")).toBe("old");
  expect(await read("source/new.txt")).toBe("new");
  expect((await fs.readdir(root)).sort()).toEqual(["source", "target"]);
});
it.each(["during-publication", "during-rollback"])(
  "retains the old tree and returns its recovery path when a foreign target appears %s",
  async (collision) => {
    await write("source/a.txt", "first");
    await write("source/b.txt", "second");
    await write("target/old.txt", "old");
    const link = fs.link.bind(fs),
      mkdir = fs.mkdir.bind(fs);
    let rollingBack = false;
    vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
      if (String(to) === file("target/b.txt")) {
        rollingBack = true;
        if (collision === "during-publication")
          await write("target/foreign.txt", "external content");
        throw Object.assign(Error("publication failed"), { code: "EIO" });
      }
      await link(from, to);
    });
    if (collision === "during-rollback")
      vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
        if (rollingBack && String(args[0]) === file("target")) {
          await mkdir(file("target"));
          await fs.writeFile(file("target/foreign.txt"), "external content");
        }
        return mkdir(...args);
      });
    const error = await invoke().catch((error) => error);
    expect(error).toMatchObject({
      code: "FILE_REPLACE_BACKUP_RETAINED",
      details: { targetPath: file("target") },
    });
    expect(
      await fs.readFile(
        path.join(error.details.backupPath, "previous/old.txt"),
        "utf8"
      )
    ).toBe("old");
    expect(await read("target/foreign.txt")).toBe("external content");
    expect(await read("source/a.txt")).toBe("first");
  }
);
it("keeps late edits to the displaced old target and the move source after the new tree commits", async () => {
  await write("source/new.txt", "new");
  await write("target/old.txt", "old");
  const rename = fs.rename.bind(fs),
    link = fs.link.bind(fs);
  let backup = "";
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    await rename(from, to);
    if (String(from) === file("target")) backup = String(to);
  });
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    await link(from, to);
    if (String(to) === file("target/new.txt"))
      await fs.writeFile(path.join(backup, "old.txt"), "late external edit");
  });
  const error = await invoke().catch((error) => error);
  expect(error).toMatchObject({ code: "FILE_REPLACE_BACKUP_RETAINED" });
  expect(
    await fs.readFile(
      path.join(error.details.backupPath, "previous/old.txt"),
      "utf8"
    )
  ).toBe("late external edit");
  expect(await read("target/new.txt")).toBe("new");
  expect(await read("source/new.txt")).toBe("new");
});

it("restores edits made to the old tree during displacement, including directory metadata", async () => {
  await write("source/new.txt", "new");
  await write("target/old.txt", "old");
  const modified = new Date("2020-02-03T04:05:06Z");
  await fs.utimes(file("target"), modified, modified);
  if (process.platform !== "win32") await fs.chmod(file("target"), 0o750);
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    await rename(from, to);
    if (String(from) === file("target"))
      await fs.writeFile(
        path.join(String(to), "old.txt"),
        "edit through original handle"
      );
  });
  await expect(invoke()).rejects.toMatchObject({ code: "FILE_CHANGED" });
  expect(await read("target/old.txt")).toBe("edit through original handle");
  const restored = await fs.stat(file("target"));
  expect(Math.abs(restored.mtimeMs - modified.getTime())).toBeLessThan(2);
  if (process.platform !== "win32") expect(restored.mode & 0o777).toBe(0o750);
  expect((await fs.readdir(root)).sort()).toEqual(["source", "target"]);
});

it.each(["copy_file", "move_file"])(
  "%s replaces an ordinary file and releases its temporary protection",
  async (method) => {
    await write("source", "new file");
    await write("target", "old file");
    await invoke(method);
    expect(await read("target")).toBe("new file");
    expect((await fs.readdir(root)).sort()).toEqual(
      method === "copy_file" ? ["source", "target"] : ["target"]
    );
  }
);
it("restores an ordinary file after publication fails", async () => {
  await write("source", "new file");
  await write("target", "old file");
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    if (String(to) === file("target") && String(from).endsWith(".tmp"))
      throw Object.assign(Error("Publication failed"), { code: "EIO" });
    await link(from, to);
  });
  await expect(invoke()).rejects.toMatchObject({ code: "EIO" });
  expect(await read("target")).toBe("old file");
  expect(await read("source")).toBe("new file");
  expect((await fs.readdir(root)).sort()).toEqual(["source", "target"]);
});
