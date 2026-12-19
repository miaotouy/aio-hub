// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createFileOperatorTool } from "./runtime";
import type { ToolCallContext } from "../tools/types";
let root: string, files: string, data: string;
const tools: ReturnType<typeof createFileOperatorTool>[] = [];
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
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-write-recovery-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
async function invoke(
  method = "write",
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
    .find(
      (entry) =>
        entry.metadata.name ===
        (method === "apply_diff" ? "apply_diff" : "write")
    )!
    .invoke(
      method === "apply_diff"
        ? { path: filename, search: "original", replace: "replacement" }
        : {
            path: filename,
            mode: method,
            content,
            ...(method === "write" ? { allowOverwrite: true } : {}),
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
// Generated edits atomically replace an existing file; new files retain exclusive creation.
it.each(["write", "append", "apply_diff"])(
  "publishes %s on a no-hardlink volume and keeps the expected contents",
  async (method) => {
    await fs.writeFile(target(), "original");
    vi.spyOn(fs, "link").mockRejectedValue(
      Object.assign(Error("Unsupported"), { code: "ENOTSUP" })
    );
    await invoke(method);
    expect(await fs.readFile(target(), "utf8")).toBe(
      method === "append" ? "originalreplacement" : "replacement"
    );
    expect(await fs.readdir(files)).toEqual(["target.txt"]);
  }
);
it.each(["write", "append"])(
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
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).endsWith(".tmp") && args[1] === "wx+") {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        await sync();
        await fs.writeFile(target(), "external edit");
      };
    }
    return handle;
  });
  await expect(invoke("apply_diff")).rejects.toMatchObject({
    code: "FILE_CHANGED",
  });
  expect(await fs.readFile(target(), "utf8")).toBe("external edit");
  expect(await fs.readdir(files)).toEqual(["target.txt"]);
});
it.runIf(process.platform === "win32").each([false, true])(
  "handles a transient sharing lock without overwriting concurrent edits (changed=%s)",
  async (edited) => {
    await fs.writeFile(target(), "original");
    const rename = fs.rename.bind(fs);
    let locked = true;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (locked && String(to) === target()) {
        locked = false;
        if (edited) await fs.writeFile(target(), "external edit");
        throw Object.assign(Error("sharing violation"), { code: "EPERM" });
      }
      return rename(from, to);
    });
    if (edited)
      await expect(invoke()).rejects.toMatchObject({ code: "FILE_CHANGED" });
    else await invoke();
    expect(await fs.readFile(target(), "utf8")).toBe(
      edited ? "external edit" : "replacement"
    );
    expect(await fs.readdir(files)).toEqual(["target.txt"]);
  }
);
it("keeps the original pathname and bytes when atomic publication fails", async () => {
  await fs.writeFile(target(), "original");
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(from).endsWith(".tmp") && String(to) === target()) {
      expect(await fs.readFile(target(), "utf8")).toBe("original");
      throw Error("Injected publication failure");
    }
    return rename(from, to);
  });
  await expect(invoke("append")).rejects.toThrow(
    "Injected publication failure"
  );
  expect(await fs.readFile(target(), "utf8")).toBe("original");
  expect(await fs.readdir(files)).toEqual(["target.txt"]);
});
it("preserves a newly created target when exclusive publication loses a race", async () => {
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    if (String(from).endsWith(".tmp") && String(to) === target())
      await fs.writeFile(target(), "external target");
    return link(from, to);
  });
  await expect(invoke()).rejects.toMatchObject({ code: "EEXIST" });
  expect(await fs.readFile(target(), "utf8")).toBe("external target");
  expect(await fs.readdir(files)).toEqual(["target.txt"]);
});
it("withdraws a fully staged cancelled edit while preserving its original file", async () => {
  await fs.writeFile(target(), "original");
  const open = fs.open.bind(fs),
    controller = new AbortController();
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).endsWith(".tmp") && args[1] === "wx+") {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        await sync();
        controller.abort(Error("Cancelled edit"));
      };
    }
    return handle;
  });
  await expect(
    invoke("write", target(), "replacement", controller.signal)
  ).rejects.toThrow("Cancelled edit");
  expect(await fs.readFile(target(), "utf8")).toBe("original");
  expect(await fs.readdir(files)).toEqual(["target.txt"]);
});
it("cleans a partial generated stage after disk exhaustion and preserves the original", async () => {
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
  const error = await invoke("write", target(), "x".repeat(600001)).catch(
    (error) => error
  );
  expect(error).toMatchObject({ code: "ENOSPC" });
  expect(await fs.readFile(target(), "utf8")).toBe("original");
  expect(await fs.readdir(files)).toEqual(["target.txt"]);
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
  await invoke("write", target(), content);
  expect(await fs.readFile(target(), "utf8")).toBe(content);
});

it("cancels a partially written edit and cleans generated bytes before returning", async () => {
  await fs.writeFile(target(), "original");
  const open = fs.open.bind(fs),
    controller = new AbortController();
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).endsWith(".tmp") && args[1] === "wx+") {
      const write = handle.write.bind(handle);
      handle.write = (async (...values: Parameters<typeof write>) => {
        const result = await write(...values);
        controller.abort(Error("Cancelled write"));
        return result;
      }) as typeof handle.write;
    }
    return handle;
  });
  await expect(
    invoke("write", target(), "x".repeat(600001), controller.signal)
  ).rejects.toThrow("Cancelled write");
  expect(await fs.readFile(target(), "utf8")).toBe("original");
  expect(await fs.readdir(files)).toEqual(["target.txt"]);
});

it("reports saved content when cancellation arrives after atomic publication", async () => {
  await fs.writeFile(target(), "original");
  const rename = fs.rename.bind(fs),
    controller = new AbortController();
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    await rename(from, to);
    if (String(from).endsWith(".tmp") && String(to) === target())
      controller.abort(Error("Cancelled after publication"));
  });
  await expect(
    invoke("write", target(), "replacement", controller.signal)
  ).rejects.toMatchObject({
    code: "FILE_WRITE_SAVED",
    details: { path: target(), size: 11 },
  });
  expect(await fs.readFile(target(), "utf8")).toBe("replacement");
  expect(await fs.readdir(files)).toEqual(["target.txt"]);
});
