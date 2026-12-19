// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createFileOperatorTool } from "./runtime";
import {
  FileReplacementJournals,
  ReplacementOperation,
} from "./transfer-journal";
import type { ToolCallContext } from "../tools/types";

let root: string, workspace: string, data: string;
const source = () => path.join(workspace, "source");
const target = () => path.join(workspace, "new", "deep", "target");
const parentRoot = () => path.join(workspace, "new");
const tools: ReturnType<typeof createFileOperatorTool>[] = [];
const journals: FileReplacementJournals[] = [];
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-parent-lifecycle-"))
  );
  workspace = path.join(root, "files");
  data = path.join(root, "app");
  await fs.mkdir(workspace);
  await fs.writeFile(source(), "source contents");
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const tool of tools.splice(0)) await tool.dispose?.();
  for (const journal of journals.splice(0)) await journal.close();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-parent-lifecycle-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
function service(journal?: FileReplacementJournals) {
  const tool = createFileOperatorTool(data, {
    replacementJournals: journal,
    loadPolicy: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [workspace],
      blackListRules: [],
      maxFileSize: 1048576,
    }),
  });
  tools.push(tool);
  return tool;
}
async function invoke(
  method = "copy",
  signal = new AbortController().signal,
  journal?: FileReplacementJournals,
  destination = target(),
  input = source()
) {
  const tool = service(journal);
  return tool.methods
    .find((entry) => entry.metadata.name === "transfer")!
    .invoke({ mode: method, sourcePath: input, targetPath: destination }, {
      taskId: crypto.randomUUID(),
      signal,
      settings: {},
      reportProgress() {},
      requestApproval: async () => {
        throw Error("Unexpected approval");
      },
    } satisfies ToolCallContext);
}
// Copy/move keep newly created target parents only after publishing the accepted target.
it.each(["copy", "move"])(
  "keeps required new parent directories after successful %s",
  async (method) => {
    await invoke(method);
    expect(await fs.readFile(target(), "utf8")).toBe("source contents");
    expect(await fs.readdir(workspace)).toEqual(
      method === "copy" ? ["new", "source"] : ["new"]
    );
  }
);
it.each(["copy", "move"])(
  "removes newly created empty parents after failed %s without touching preexisting directories",
  async (method) => {
    const mkdir = fs.mkdir.bind(fs);
    vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
      if (String(args[0]) === path.dirname(target()))
        throw Object.assign(Error("Disk full"), { code: "ENOSPC" });
      return mkdir(...args);
    });
    await expect(invoke(method)).rejects.toMatchObject({ code: "ENOSPC" });
    expect(await fs.readdir(workspace)).toEqual(["source"]);
    expect(await fs.readFile(source(), "utf8")).toBe("source contents");
  }
);
it("preserves an existing parent and external children when publication fails", async () => {
  await fs.mkdir(parentRoot());
  await fs.writeFile(path.join(parentRoot(), "existing.txt"), "existing");
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    if (String(to) === target()) throw Error("Injected publish failure");
    return link(from, to);
  });
  await expect(invoke()).rejects.toThrow("Injected publish failure");
  expect(await fs.readdir(parentRoot())).toEqual(["existing.txt"]);
  expect(
    await fs.readFile(path.join(parentRoot(), "existing.txt"), "utf8")
  ).toBe("existing");
});
it("retains a newly created parent containing another program's file and reports its recovery paths", async () => {
  const mkdir = fs.mkdir.bind(fs);
  vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
    if (String(args[0]) === path.dirname(target())) {
      await fs.writeFile(path.join(parentRoot(), "external.txt"), "external");
      throw Object.assign(Error("Denied"), { code: "EACCES" });
    }
    return mkdir(...args);
  });
  await expect(invoke()).rejects.toMatchObject({
    code: "FILE_TRANSFER_RECOVERY_REQUIRED",
    details: { parentPaths: [parentRoot(), path.dirname(target())] },
  });
  expect(
    await fs.readFile(path.join(parentRoot(), "external.txt"), "utf8")
  ).toBe("external");
  expect(await fs.readFile(source(), "utf8")).toBe("source contents");
});
it("cleans recorded parents after cancellation while preserving the source", async () => {
  const controller = new AbortController(),
    remember = ReplacementOperation.prototype.remember;
  vi.spyOn(ReplacementOperation.prototype, "remember").mockImplementation(
    function (this: ReplacementOperation, bucket, filename, value) {
      remember.call(this, bucket, filename, value);
      if (bucket === "parents")
        controller.abort(Error("Cancelled during mkdir"));
    }
  );
  await expect(invoke("move", controller.signal)).rejects.toThrow(
    "Cancelled during mkdir"
  );
  expect(await fs.readdir(workspace)).toEqual(["source"]);
});
it("uses the live creation identity to roll back when its checkpoint cannot be saved", async () => {
  const remember = ReplacementOperation.prototype.remember;
  vi.spyOn(ReplacementOperation.prototype, "remember").mockImplementation(
    function (this: ReplacementOperation, bucket, filename, value) {
      if (bucket === "parents") throw Error("Checkpoint unavailable");
      return remember.call(this, bucket, filename, value);
    }
  );
  // The live owner still knows the created identity and can remove its empty directory safely.
  await expect(invoke()).rejects.toThrow("Checkpoint unavailable");
  expect(await fs.readdir(workspace)).toEqual(["source"]);
});
it("refuses to publish through a replaced created parent and preserves both trees", async () => {
  const ready = ReplacementOperation.prototype.parentsReady;
  let replaced = false;
  const mkdir = fs.mkdir.bind(fs),
    rename = fs.rename.bind(fs);
  const owned = path.join(workspace, "owned-tree");
  vi.spyOn(ReplacementOperation.prototype, "parentsReady").mockImplementation(
    function (this: ReplacementOperation, value) {
      ready.call(this, value);
      replaced = true;
    }
  );
  const lstat = fs.lstat.bind(fs);
  vi.spyOn(fs, "lstat").mockImplementation(async (...args) => {
    if (replaced && String(args[0]) === path.dirname(target())) {
      replaced = false;
      await rename(parentRoot(), owned);
      await mkdir(path.dirname(target()), { recursive: true });
      await fs.writeFile(path.join(parentRoot(), "external.txt"), "external");
    }
    return lstat(...args);
  });
  await expect(invoke()).rejects.toMatchObject({
    code: "FILE_TRANSFER_RECOVERY_REQUIRED",
  });
  expect(
    await fs.readFile(path.join(parentRoot(), "external.txt"), "utf8")
  ).toBe("external");
  expect(await fs.readdir(owned)).toEqual(["deep"]);
  expect(await fs.readFile(source(), "utf8")).toBe("source contents");
});
it("reserves a provisional parent tree against competing sibling transfers", async () => {
  const journal = new FileReplacementJournals(data);
  journals.push(journal);
  let enter!: () => void, resume!: () => void;
  const entered = new Promise<void>((resolve) => {
      enter = resolve;
    }),
    released = new Promise<void>((resolve) => {
      resume = resolve;
    });
  const mkdir = fs.mkdir.bind(fs);
  let paused = false;
  vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
    const result = await mkdir(...args);
    if (!paused && String(args[0]) === parentRoot()) {
      paused = true;
      enter();
      await released;
    }
    return result;
  });
  const otherSource = path.join(workspace, "other-source");
  await fs.writeFile(otherSource, "independent source");
  const first = invoke("copy", undefined, journal);
  try {
    await entered;
    await expect(
      invoke(
        "copy",
        undefined,
        journal,
        path.join(parentRoot(), "sibling"),
        otherSource
      )
    ).rejects.toMatchObject({ code: "FILE_TRANSFER_ACTIVE" });
  } finally {
    resume();
  }
  await first;
  expect(await fs.readFile(target(), "utf8")).toBe("source contents");
});

// Refusing admission must precede every externally visible mkdir.
it("creates no parent directory when accepting its journal fails", async () => {
  vi.spyOn(FileReplacementJournals.prototype, "begin").mockRejectedValueOnce(
    Error("Journal full")
  );
  await expect(invoke()).rejects.toThrow("Journal full");
  expect(await fs.readdir(workspace)).toEqual(["source"]);
});

// A future whitelist root authorizes its descendants; its existing ancestor only supplies volume capabilities.
it.each(["write", "copy", "move"])(
  "publishes through a not-yet-created whitelist root during %s",
  async (method) => {
    const granted = path.join(root, "new-grant");
    const destination = path.join(granted, "deep", "target");
    const tool = createFileOperatorTool(data, {
      loadPolicy: async () => ({
        sandboxMode: "whitelist",
        allowedDirectories: [workspace, granted],
        blackListRules: [],
        maxFileSize: 1048576,
      }),
    });
    tools.push(tool);
    await tool.methods
      .find(
        (entry) =>
          entry.metadata.name === (method === "write" ? "write" : "transfer")
      )!
      .invoke(
        method === "write"
          ? { mode: method, path: destination, content: "source contents" }
          : { mode: method, sourcePath: source(), targetPath: destination },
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
    expect(await fs.readFile(destination, "utf8")).toBe("source contents");
    expect(await fs.readdir(granted)).toEqual(["deep"]);
    expect(await fs.readdir(workspace)).toEqual(
      method === "move" ? [] : ["source"]
    );
  }
);
