// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createFileOperatorTool } from "./runtime";
import * as metadata from "./metadata";
import type { ToolCallContext } from "../tools/types";

// Protect actual copy/move contracts on non-hardlink volumes: exclusive targets, verified bytes and recoverable failure.
let root: string, files: string, app: string;
const file = (name: string) => path.join(files, name);
const bytes = Buffer.alloc(600_001).map((_, index) => index % 251);
async function write(name: string, body: string | Uint8Array) {
  await fs.mkdir(path.dirname(file(name)), { recursive: true });
  await fs.writeFile(file(name), body);
}
function noLinks(code = "EPERM") {
  return vi
    .spyOn(fs, "link")
    .mockRejectedValue(Object.assign(Error("Hardlinks unavailable"), { code }));
}
async function invoke(
  method = "move",
  controller = new AbortController(),
  writeArgs?: { path: string; content: string; allowOverwrite: boolean }
) {
  const tool = createFileOperatorTool(app, {
    loadPolicy: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [files],
      blackListRules: [],
      maxFileSize: 2 * 1024 * 1024,
    }),
  });
  try {
    return await tool.methods
      .find(
        (entry) => entry.metadata.name === (writeArgs ? "write" : "transfer")
      )!
      .invoke(
        writeArgs
          ? { ...writeArgs, mode: "write" }
          : {
              mode: method,
              sourcePath: file("source"),
              targetPath: file("target"),
              allowOverwrite: true,
            },
        {
          taskId: crypto.randomUUID(),
          signal: controller.signal,
          settings: {},
          reportProgress() {},
          requestApproval: async () => {
            throw Error("Unexpected approval");
          },
        } satisfies ToolCallContext
      );
  } finally {
    await tool.dispose?.();
  }
}
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-volume-copy-"))
  );
  files = path.join(root, "files");
  app = path.join(root, "app");
  await fs.mkdir(files);
});
afterEach(async () => {
  vi.restoreAllMocks();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-volume-copy-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it.each([
  ["copy", "file", "EPERM"],
  ["move", "directory", "EOPNOTSUPP"],
  ["copy", "directory", "ENOTSUP"],
  ["move", "file", "EXDEV"],
])(
  "%s publishes a complete %s with exclusive copying after %s",
  async (method, kind, code) => {
    const directory = kind === "directory";
    await write(directory ? "source/nested/body.bin" : "source", bytes);
    await write(directory ? "target/obsolete.txt" : "target", "old contents");
    noLinks(code);
    await invoke(method);
    expect(
      await fs.readFile(file(directory ? "target/nested/body.bin" : "target"))
    ).toEqual(bytes);
    if (directory) expect(await fs.readdir(file("target"))).toEqual(["nested"]);
    expect((await fs.readdir(files)).sort()).toEqual(
      method === "move" ? ["target"] : ["source", "target"]
    );
  }
);
it("handles short writes without truncating or duplicating the copied file", async () => {
  await write("source", bytes);
  noLinks();
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]) === file("target") && args[1] === "wx+") {
      const write = handle.write.bind(handle);
      Object.defineProperty(handle, "write", {
        value: async (
          buffer: Uint8Array,
          offset: number,
          length: number,
          position: number
        ) => write(buffer, offset, Math.min(length, 8191), position),
      });
    }
    return handle;
  });
  await invoke("copy");
  expect(await fs.readFile(file("target"))).toEqual(bytes);
});
it("keeps an external target and the old backup when exclusive creation loses a race", async () => {
  await write("source", bytes);
  await write("target", "old contents");
  noLinks();
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    if (String(args[0]) === file("target") && args[1] === "wx+")
      await fs.writeFile(file("target"), "external");
    return open(...args);
  });
  const failure = await invoke().catch((error) => error);
  expect(failure.code).toBe("FILE_REPLACE_BACKUP_RETAINED");
  expect(
    await fs.readFile(path.join(failure.details.backupPath, "previous"), "utf8")
  ).toBe("old contents");
  expect(await fs.readFile(file("target"), "utf8")).toBe("external");
  expect(await fs.readFile(file("source"))).toEqual(bytes);
});
it("restores the old tree through exclusive copies when a later publication fails", async () => {
  await write("source/a.bin", bytes);
  await write("source/b.txt", "new b");
  await write("target/nested/old.txt", "old contents");
  noLinks();
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    if (String(args[0]) === file("target/b.txt") && args[1] === "wx+")
      throw Object.assign(Error("publication failed"), { code: "EIO" });
    return open(...args);
  });
  await expect(invoke()).rejects.toMatchObject({ code: "EIO" });
  expect(await fs.readFile(file("target/nested/old.txt"), "utf8")).toBe(
    "old contents"
  );
  expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
});
it.each(["disk-full", "cancelled", "external-edit"])(
  "retains partial or edited copies and old contents after %s",
  async (scenario) => {
    await write("source", bytes);
    await write("target", "old contents");
    noLinks();
    const controller = new AbortController(),
      open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args);
      if (String(args[0]) === file("target") && args[1] === "wx+") {
        const write = handle.write.bind(handle);
        let count = 0;
        Object.defineProperty(handle, "write", {
          value: async (
            buffer: Uint8Array,
            offset: number,
            length: number,
            position: number
          ) => {
            if (scenario === "disk-full" && count++ > 0)
              throw Object.assign(Error("disk full"), { code: "ENOSPC" });
            const result = await write(buffer, offset, length, position);
            if (scenario === "cancelled") controller.abort();
            return result;
          },
        });
        if (scenario === "external-edit") {
          const sync = handle.sync.bind(handle);
          handle.sync = async () => {
            await sync();
            const outside = await open(file("target"), "r+");
            try {
              await outside.write(Buffer.from("external"), 0, 8, 0);
            } finally {
              await outside.close();
            }
          };
        }
      }
      return handle;
    });
    const failure = await invoke("move", controller).catch((error) => error);
    expect(failure).toMatchObject({
      code: "FILE_REPLACE_BACKUP_RETAINED",
      details: { targetPath: file("target") },
    });
    expect(
      await fs.readFile(
        path.join(failure.details.backupPath, "previous"),
        "utf8"
      )
    ).toBe("old contents");
    expect(await fs.readFile(file("source"))).toEqual(bytes);
    const partial = await fs.readFile(file("target"));
    expect(partial.length).toBeGreaterThan(0);
    if (scenario === "external-edit")
      expect(partial.subarray(0, 8).toString()).toBe("external");
  }
);
it("propagates access denial without attempting exclusive-copy fallback", async () => {
  await write("source", bytes);
  noLinks("EACCES");
  const open = vi.spyOn(fs, "open");
  await expect(invoke()).rejects.toMatchObject({ code: "EACCES" });
  expect(
    open.mock.calls.some(
      ([filename, flags]) =>
        String(filename) === file("target") && flags === "wx+"
    )
  ).toBe(false);
  expect(await fs.readFile(file("source"))).toEqual(bytes);
});

// A network provider can report its client clock until the first synchronized reopen.
// Settling that clock before version checks keeps an unchanged, durable copy publishable.
it.each(["copy", "move"])(
  "%s publishes copies whose storage clock settles on synchronization",
  async (method) => {
    await write("source", bytes);
    noLinks();
    const pending = new Set<string>();
    const copy = fs.copyFile.bind(fs),
      open = fs.open.bind(fs);
    const capture = metadata.captureFileMetadata;
    const settle = async (filename: string) => {
      if (!pending.delete(filename)) return;
      const info = await fs.stat(filename);
      await fs.utimes(filename, info.atime, new Date(info.mtimeMs - 5000));
    };
    vi.spyOn(fs, "copyFile").mockImplementation(async (...args) => {
      await copy(...args);
      pending.add(String(args[1]));
    });
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args),
        sync = handle.sync.bind(handle);
      handle.sync = async () => {
        await sync();
        await settle(String(args[0]));
      };
      return handle;
    });
    vi.spyOn(metadata, "captureFileMetadata").mockImplementation(
      async (filename) => {
        const saved = await capture(filename);
        return {
          dispose: () => saved.dispose(),
          async apply(target) {
            await settle(target);
            await saved.apply(target);
          },
        };
      }
    );
    await invoke(method);
    expect(await fs.readFile(file("target"))).toEqual(bytes);
    expect((await fs.readdir(files)).sort()).toEqual(
      method === "copy" ? ["source", "target"] : ["target"]
    );
  }
);

it.each(["copy", "move", "write"])(
  "%s verifies completed bytes after the storage provider closes its writer",
  async (method) => {
    await write("source", bytes);
    await write("target", "old body");
    noLinks();
    const open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args);
      if (args[1] === "wx+") {
        const close = handle.close.bind(handle);
        let closed = false;
        handle.close = async () => {
          await close();
          if (!closed) {
            closed = true;
            const filename = String(args[0]),
              info = await fs.stat(filename);
            await fs.utimes(
              filename,
              info.atime,
              new Date(info.mtimeMs - 5000)
            );
          }
        };
      }
      return handle;
    });
    if (method === "write") {
      const tool = createFileOperatorTool(app, {
        loadPolicy: async () => ({
          sandboxMode: "whitelist",
          allowedDirectories: [files],
          blackListRules: [],
          maxFileSize: 2 * 1024 * 1024,
        }),
      });
      try {
        await tool.methods
          .find((entry) => entry.metadata.name === "write")!
          .invoke(
            {
              mode: "write",
              path: file("target"),
              content: "edited body",
              allowOverwrite: true,
            },
            {
              taskId: crypto.randomUUID(),
              signal: new AbortController().signal,
              settings: {},
              reportProgress() {},
              requestApproval: async () => {
                throw Error("Unexpected approval");
              },
            }
          );
      } finally {
        await tool.dispose?.();
      }
      expect(await fs.readFile(file("target"), "utf8")).toBe("edited body");
    } else {
      await invoke(method);
      expect(await fs.readFile(file("target"))).toEqual(bytes);
    }
    expect((await fs.readdir(files)).sort()).toEqual(
      method === "move" ? ["target"] : ["source", "target"]
    );
  }
);

it("retains a same-size external edit made while the copied writer closes", async () => {
  await write("source", bytes);
  await write("target", "old body");
  noLinks();
  const open = fs.open.bind(fs),
    external = Buffer.alloc(bytes.length, 120);
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]) === file("target") && args[1] === "wx+") {
      const close = handle.close.bind(handle);
      let closed = false;
      handle.close = async () => {
        await close();
        if (!closed) {
          closed = true;
          await fs.writeFile(file("target"), external);
        }
      };
    }
    return handle;
  });
  const failure = await invoke("move").catch((error) => error);
  expect(failure).toMatchObject({ code: "FILE_REPLACE_BACKUP_RETAINED" });
  expect(await fs.readFile(file("target"))).toEqual(external);
  expect(await fs.readFile(file("source"))).toEqual(bytes);
  expect(
    await fs.readFile(path.join(failure.details.backupPath, "previous"), "utf8")
  ).toBe("old body");
});

it.runIf(process.platform === "linux").each(["write", "copy", "move"])(
  "%s completes on CIFS when hardlinking would refresh delayed inode timestamps",
  async (method) => {
    await write("source", bytes);
    await write("target", "old body");
    vi.spyOn(fs, "statfs").mockResolvedValue({
      ...(await fs.statfs(files)),
      type: 0xff534d42,
    });
    const link = fs.link.bind(fs);
    vi.spyOn(fs, "link").mockImplementation(async (source, target) => {
      await link(source, target);
      const info = await fs.stat(source);
      await fs.utimes(source, info.atime, new Date(info.mtimeMs + 5000));
    });
    await invoke(
      method,
      undefined,
      method === "write"
        ? { path: file("target"), content: "edited body", allowOverwrite: true }
        : undefined
    );
    expect(await fs.readFile(file("target"))).toEqual(
      method === "write" ? Buffer.from("edited body") : bytes
    );
    expect((await fs.readdir(files)).sort()).toEqual(
      method === "move" ? ["target"] : ["source", "target"]
    );
  }
);
