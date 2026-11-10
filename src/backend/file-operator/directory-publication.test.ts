// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { publishDirectory } from "./transfer";
import {
  FileReplacementJournals,
  ReplacementOperation,
} from "./transfer-journal";
import {
  FileSecurity,
  canonicalPath,
} from "../../background-runtime/host/file-security";
import type { ToolCallContext } from "../tools/types";
let home: string, files: string, journals: FileReplacementJournals;
beforeEach(async () => {
  home = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-tree-publication-"))
  );
  files = path.join(home, "files");
  await fs.mkdir(files);
  journals = new FileReplacementJournals(path.join(home, "app"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await journals.close();
  if (!path.basename(home).startsWith("aio-tree-publication-"))
    throw Error("Unsafe cleanup");
  await fs.rm(home, { recursive: true, force: true });
});
const entries = () =>
  new Map([
    ["nested/first.txt", Buffer.from("first")],
    ["nested/second.txt", Buffer.from("second")],
  ]);
function publication(
  signal = new AbortController().signal,
  guard?: (paths: string[]) => Promise<void>
) {
  const access = {
    security: new FileSecurity({
      sandboxMode: "whitelist",
      allowedDirectories: [files],
      blackListRules: [],
      maxFileSize: 1048576,
    }),
    guard: async (paths: string[] = []) => {
      signal.throwIfAborted();
      for (const name of paths)
        if (path.relative(name, await canonicalPath(name)))
          throw Error("Redirected path");
      await guard?.(paths);
    },
  };
  const context: ToolCallContext = {
    taskId: crypto.randomUUID(),
    signal,
    settings: {},
    reportProgress() {},
    async requestApproval() {
      throw Error("Unexpected approval");
    },
  };
  return (value = entries()) =>
    publishDirectory(
      path.join(files, "target"),
      value,
      access,
      context,
      journals
    );
}
// Complete-directory output is a public export behavior: no overwrite/merge and recoverable interrupted publication.
it("publishes the full new directory on a no-hardlink volume and refuses to merge an existing target", async () => {
  vi.spyOn(fs, "link").mockRejectedValue(
    Object.assign(Error("Unsupported"), { code: "ENOTSUP" })
  );
  const publish = publication();
  await publish();
  expect(
    await fs.readFile(path.join(files, "target/nested/second.txt"), "utf8")
  ).toBe("second");
  await expect(
    publish(new Map([["new.txt", Buffer.from("new")]]))
  ).rejects.toThrow();
  expect(await fs.readdir(files)).toEqual(["target"]);
  expect(await fs.readdir(path.join(files, "target"))).toEqual(["nested"]);
});
it("withdraws owned output and staged data when publication fails after a first file", async () => {
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (source, target) => {
    if (String(target).endsWith("second.txt"))
      throw Object.assign(Error("Disk full"), { code: "ENOSPC" });
    return link(source, target);
  });
  await expect(publication()()).rejects.toThrow("Disk full");
  expect(await fs.readdir(files)).toEqual([]);
  expect(await journals.recover()).toEqual([]);
});
it("keeps concurrent additions for explicit recovery instead of recursively deleting the output directory", async () => {
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (source, target) => {
    if (String(target).endsWith("second.txt")) {
      await fs.writeFile(path.join(files, "target/user.txt"), "user content");
      throw Object.assign(Error("Disk full"), { code: "ENOSPC" });
    }
    return link(source, target);
  });
  await expect(publication()()).rejects.toMatchObject({
    code: "FILE_TRANSFER_RECOVERY_REQUIRED",
  });
  expect(await fs.readFile(path.join(files, "target/user.txt"), "utf8")).toBe(
    "user content"
  );
  await journals.close();
  journals = new FileReplacementJournals(path.join(home, "app"));
  const recovery = await journals.recover();
  expect(recovery).toHaveLength(1);
  expect(await fs.readFile(path.join(files, "target/user.txt"), "utf8")).toBe(
    "user content"
  );
});
it("drains cancellation during staging and rejects portable path collisions before any write", async () => {
  const controller = new AbortController();
  let interrupted = false;
  const publish = publication(controller.signal, async (paths) => {
    if (
      !interrupted &&
      paths.some((p) => p.includes(".aio-") && p.endsWith("second.txt"))
    ) {
      interrupted = true;
      controller.abort();
      controller.signal.throwIfAborted();
    }
  });
  // A deterministic cancellation at the second staged file leaves the public target absent.
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(
    async (...args: Parameters<typeof fs.open>) => {
      if (String(args[0]).endsWith("second.txt")) {
        controller.abort();
        controller.signal.throwIfAborted();
      }
      return open(...args);
    }
  );
  await expect(publish()).rejects.toThrow();
  expect(await fs.readdir(files)).toEqual([]);
  await expect(
    publication()(
      new Map([
        ["A.txt", Buffer.from("a")],
        ["a.txt", Buffer.from("b")],
      ])
    )
  ).rejects.toMatchObject({ code: "FILE_PATH_CONFLICT" });
  await expect(
    publication()(
      new Map([
        ["file", Buffer.from("a")],
        ["file/child", Buffer.from("b")],
      ])
    )
  ).rejects.toMatchObject({ code: "FILE_PATH_CONFLICT" });
});

it("retains unexpected staged files for review without publishing their contents", async () => {
  let injected = "";
  const phase = ReplacementOperation.prototype.phase;
  vi.spyOn(ReplacementOperation.prototype, "phase").mockImplementation(
    function (this: ReplacementOperation, value) {
      phase.call(this, value);
      if (value === "publishing" && !injected) {
        injected = path.join(this.record.stage, "unowned.txt");
        writeFileSync(injected, "unowned content");
      }
    }
  );
  await expect(publication()()).rejects.toMatchObject({
    code: "FILE_TRANSFER_RECOVERY_REQUIRED",
  });
  expect(await fs.readFile(injected, "utf8")).toBe("unowned content");
  expect(
    await fs.stat(path.join(files, "target")).catch(() => null)
  ).toBeNull();
});
