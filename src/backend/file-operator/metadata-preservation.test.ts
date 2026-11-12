// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { createFileOperatorTool } from "./runtime";
import * as metadata from "./metadata";
import { ToolRuntimeError } from "../tools/types";
import type { ToolArguments } from "../../shared/runtime/tools";
let root: string, files: string;
let tool: ReturnType<typeof createFileOperatorTool>;
const file = (name: string) => path.join(files, name);
const invoke = (method: string, args: ToolArguments) =>
  tool.methods
    .find((entry) => entry.metadata.name === method)!
    .invoke(args, {
      taskId: crypto.randomUUID(),
      settings: {},
      signal: new AbortController().signal,
      reportProgress() {},
      requestApproval: async () => {
        throw Error("Unexpected approval");
      },
    });
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-file-metadata-"))
  );
  files = path.join(root, "files");
  await fs.mkdir(files);
  tool = createFileOperatorTool(path.join(root, "app"), {
    loadPolicy: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [files],
      blackListRules: [],
      maxFileSize: 1024 * 1024,
    }),
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await tool.dispose?.();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-file-metadata-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
async function acl(filename: string, write = false) {
  const script = path.join(root, write ? "acl-set.ps1" : "acl-read.ps1");
  await fs.writeFile(
    script,
    write
      ? '$acl=[Security.AccessControl.FileSecurity]::new();$acl.SetAccessRuleProtection($true,$false);$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,"FullControl","Allow"));[IO.File]::SetAccessControl($args[0],$acl)'
      : "[IO.File]::GetAccessControl($args[0]).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)",
    "utf8"
  );
  return (
    await promisify(execFile)(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-File", script, filename],
      { windowsHide: true }
    )
  ).stdout.trim();
}
it("preserves the existing file mode across an atomic edit", async () => {
  await fs.writeFile(file("target"), "before");
  await fs.chmod(file("target"), 0o640);
  const mode = (await fs.stat(file("target"))).mode;
  await invoke("write_file", {
    path: file("target"),
    content: "after",
    allowOverwrite: true,
  });
  expect(await fs.readFile(file("target"), "utf8")).toBe("after");
  expect((await fs.stat(file("target"))).mode).toBe(mode);
});
it.runIf(process.platform === "win32")(
  "preserves a protected DACL and binary alternate streams across an atomic text edit",
  async () => {
    await fs.writeFile(file("note"), "original");
    await fs.writeFile(
      file("note") + ":aio-extra",
      Buffer.from([0, 255, 1, 42])
    );
    await acl(file("note"), true);
    const before = await acl(file("note"));
    await invoke("write_file", {
      path: file("note"),
      content: "edited body",
      allowOverwrite: true,
    });
    expect(await fs.readFile(file("note"), "utf8")).toBe("edited body");
    expect(await fs.readFile(file("note") + ":aio-extra")).toEqual(
      Buffer.from([0, 255, 1, 42])
    );
    expect(await acl(file("note"))).toBe(before);
  }
);
it.runIf(process.platform === "win32").each(["copy_file", "move_file"])(
  "preserves metadata through real %s publication without hardlinks",
  async (method) => {
    await fs.mkdir(file("source"));
    await fs.writeFile(file("source/body"), "new body");
    await fs.writeFile(file("source/body") + ":aio-extra", "auxiliary");
    await acl(file("source/body"), true);
    const before = await acl(file("source/body"));
    const birth = (await fs.stat(file("source/body"))).birthtimeMs;
    await fs.mkdir(file("target"));
    await fs.writeFile(file("target/old"), "before");
    vi.spyOn(fs, "link").mockRejectedValue(
      Object.assign(Error("non-hardlink volume"), { code: "EOPNOTSUPP" })
    );
    await invoke(method, {
      sourcePath: file("source"),
      targetPath: file("target"),
      allowOverwrite: true,
    });
    expect(await fs.readFile(file("target/body"), "utf8")).toBe("new body");
    expect(await fs.readFile(file("target/body") + ":aio-extra", "utf8")).toBe(
      "auxiliary"
    );
    expect(await acl(file("target/body"))).toBe(before);
    expect((await fs.stat(file("target/body"))).birthtimeMs).toBe(birth);
    expect(await fs.readdir(file("target"))).toEqual(["body"]);
    expect(
      await fs.stat(file("source")).then(
        () => true,
        () => false
      )
    ).toBe(method === "copy_file");
  }
);
it.each(["existing", "new-with-parents", "new-whitelist-root"])(
  "keeps %s paths unchanged when the publication volume lacks stable identity",
  async (kind) => {
    const existing = kind === "existing";
    if (kind === "new-whitelist-root") await fs.rmdir(files);
    const target = file(existing ? "target" : "new/deep/target");
    if (existing) await fs.writeFile(target, "keep old target");
    const before = existing ? await fs.stat(target) : undefined;
    vi.spyOn(metadata, "assertFileReplacementSupported").mockRejectedValue(
      new ToolRuntimeError(
        "FILE_METADATA_UNSUPPORTED",
        "unsafe publication identity"
      )
    );
    await expect(
      invoke("write_file", {
        path: target,
        content: "replacement",
        allowOverwrite: true,
      })
    ).rejects.toMatchObject({ code: "FILE_METADATA_UNSUPPORTED" });
    if (kind === "new-whitelist-root")
      await expect(fs.stat(files)).rejects.toMatchObject({ code: "ENOENT" });
    else expect(await fs.readdir(files)).toEqual(existing ? ["target"] : []);
    if (before) {
      expect(await fs.readFile(target, "utf8")).toBe("keep old target");
      const after = await fs.stat(target);
      expect([after.dev, after.ino]).toEqual([before.dev, before.ino]);
    }
  }
);
it("leaves source and old target untouched when metadata cannot be captured", async () => {
  await fs.writeFile(file("source"), "keep source");
  await fs.writeFile(file("target"), "keep target");
  vi.spyOn(metadata, "captureFileMetadata").mockRejectedValue(
    Error("metadata denied")
  );
  await expect(
    invoke("move_file", {
      sourcePath: file("source"),
      targetPath: file("target"),
      allowOverwrite: true,
    })
  ).rejects.toThrow();
  expect(await fs.readFile(file("source"), "utf8")).toBe("keep source");
  expect(await fs.readFile(file("target"), "utf8")).toBe("keep target");
});
it("retains the original target when extended attributes cannot be applied to a staged edit", async () => {
  await fs.writeFile(file("target"), "original");
  vi.spyOn(metadata, "captureFileMetadata").mockResolvedValue({
    dispose() {},
    apply: async () => {
      throw Error("destination lacks metadata support");
    },
  });
  await expect(
    invoke("write_file", {
      path: file("target"),
      content: "new",
      allowOverwrite: true,
    })
  ).rejects.toThrow();
  expect(await fs.readFile(file("target"), "utf8")).toBe("original");
});
it("does not adopt an external file replacing the metadata target during application", async () => {
  await fs.writeFile(file("target"), "original");
  let replaced: string | undefined;
  vi.spyOn(metadata, "captureFileMetadata").mockResolvedValue({
    dispose() {},
    apply: async (filename) => {
      await fs.unlink(filename);
      await fs.writeFile(filename, "external body");
      replaced = filename;
    },
  });
  await expect(
    invoke("write_file", {
      path: file("target"),
      content: "new",
      allowOverwrite: true,
    })
  ).rejects.toThrow();
  expect(await fs.readFile(file("target"), "utf8")).toBe("original");
  expect(replaced).toBeDefined();
  expect(await fs.readFile(replaced!, "utf8")).toBe("external body");
});

it.runIf(process.platform === "win32")(
  "keeps read-only attributes on both published and retained source files without hardlinks",
  async () => {
    vi.spyOn(fs, "link").mockRejectedValue(
      Object.assign(Error("no hardlinks"), { code: "EOPNOTSUPP" })
    );
    await fs.writeFile(file("source"), "read-only body");
    await fs.chmod(file("source"), 0o444);
    try {
      await invoke("copy_file", {
        sourcePath: file("source"),
        targetPath: file("target"),
      });
      expect((await fs.stat(file("source"))).mode & 0o200).toBe(0);
      expect((await fs.stat(file("target"))).mode & 0o200).toBe(0);
      expect(await fs.readFile(file("target"), "utf8")).toBe("read-only body");
    } finally {
      await fs.chmod(file("source"), 0o600);
      await fs.chmod(file("target"), 0o600).catch(() => {});
    }
  }
);

it.runIf(process.platform !== "win32")(
  "copies a read-only directory while retaining its published mode",
  async () => {
    await fs.mkdir(file("source"));
    await fs.writeFile(file("source/body"), "keep");
    await fs.chmod(file("source"), 0o555);
    try {
      await invoke("copy_file", {
        sourcePath: file("source"),
        targetPath: file("target"),
      });
      expect(await fs.readFile(file("target/body"), "utf8")).toBe("keep");
      expect((await fs.stat(file("target"))).mode & 0o777).toBe(0o555);
      expect((await fs.stat(file("source"))).mode & 0o777).toBe(0o555);
    } finally {
      await fs.chmod(file("source"), 0o700);
      await fs.chmod(file("target"), 0o700).catch(() => {});
    }
  }
);

it.runIf(process.platform === "win32")(
  "preserves both files when offline storage cannot be transferred safely",
  async () => {
    await fs.writeFile(file("source"), "keep offline source");
    await fs.writeFile(file("target"), "keep old target");
    await promisify(execFile)("attrib.exe", ["+O", file("source")], {
      windowsHide: true,
    });
    await expect(
      invoke("move_file", {
        sourcePath: file("source"),
        targetPath: file("target"),
        allowOverwrite: true,
      })
    ).rejects.toMatchObject({ code: "FILE_METADATA_UNSUPPORTED" });
    expect(await fs.readFile(file("source"), "utf8")).toBe(
      "keep offline source"
    );
    expect(await fs.readFile(file("target"), "utf8")).toBe("keep old target");
  }
);

it
  .runIf(process.platform === "win32")
  .each(["write_file", "copy_file", "move_file"])(
  "retains compressed storage and alternate bytes through %s without hardlinks",
  async (method) => {
    const before = "compressed source\n".repeat(2048);
    await fs.writeFile(file("source"), before);
    const extra = Buffer.from([0, 1, 17, 255, 128]);
    await fs.writeFile(file("source") + ":extra", extra);
    await promisify(execFile)(
      "compact.exe",
      ["/C", "/I", "/Q", "/F", file("source")],
      { windowsHide: true }
    );
    vi.spyOn(fs, "link").mockRejectedValue(
      Object.assign(Error("no hardlinks"), { code: "EOPNOTSUPP" })
    );
    const edited = "new compressed body";
    await invoke(
      method,
      method === "write_file"
        ? { path: file("source"), content: edited, allowOverwrite: true }
        : { sourcePath: file("source"), targetPath: file("target") }
    );
    const output = method === "write_file" ? file("source") : file("target");
    expect(await fs.readFile(output, "utf8")).toBe(
      method === "write_file" ? edited : before
    );
    expect(await fs.readFile(output + ":extra")).toEqual(extra);
    const script = path.join(root, "compression-read.ps1");
    await fs.writeFile(
      script,
      "[int](Get-Item -LiteralPath $args[0]).Attributes"
    );
    const state = await promisify(execFile)(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-File", script, output],
      { windowsHide: true }
    );
    expect(Number(state.stdout.trim()) & 0x800).toBe(0x800);
    expect(
      await fs.stat(file("source")).then(
        () => true,
        () => false
      )
    ).toBe(method !== "move_file");
  }
);

it
  .runIf(process.platform === "win32")
  .each(["write_file", "copy_file", "move_file"])(
  "preserves sparse main and named streams through %s without hardlinks",
  async (method) => {
    const bytes = Buffer.alloc(524288);
    bytes[0] = 1;
    bytes[bytes.length - 1] = 2;
    const extra = Buffer.from(bytes);
    extra[0] = 17;
    extra[extra.length - 1] = 18;
    await fs.writeFile(file("source"), bytes);
    await fs.writeFile(file("source") + ":sparse", extra);
    await fs.writeFile(file("target"), "old target");
    const run = promisify(execFile);
    for (const filename of [file("source"), file("source") + ":sparse"]) {
      await run("fsutil.exe", ["sparse", "setflag", filename], {
        windowsHide: true,
      });
      await run(
        "fsutil.exe",
        ["sparse", "setrange", filename, "65536", "327680"],
        { windowsHide: true }
      );
    }
    const allocation = async (filename: string) =>
      (
        await run("fsutil.exe", ["sparse", "queryrange", filename], {
          windowsHide: true,
        })
      ).stdout;
    const mainAllocation = await allocation(file("source")),
      extraAllocation = await allocation(file("source") + ":sparse");
    vi.spyOn(fs, "link").mockRejectedValue(
      Object.assign(Error("no hardlinks"), { code: "EOPNOTSUPP" })
    );
    const edited = Buffer.from(bytes);
    edited.write("keep edited hole", 131072, "utf8");
    await invoke(
      method,
      method === "write_file"
        ? {
            path: file("source"),
            content: edited.toString("utf8"),
            allowOverwrite: true,
          }
        : {
            sourcePath: file("source"),
            targetPath: file("target"),
            allowOverwrite: true,
          }
    );
    const output = method === "write_file" ? file("source") : file("target");
    expect(await fs.readFile(output)).toEqual(
      method === "write_file" ? edited : bytes
    );
    expect(await fs.readFile(output + ":sparse")).toEqual(extra);
    expect(await allocation(output + ":sparse")).toBe(extraAllocation);
    if (method !== "write_file")
      expect(await allocation(output)).toBe(mainAllocation);
    expect(
      await fs.stat(file("source")).then(
        () => true,
        () => false
      )
    ).toBe(method !== "move_file");
  }
);

it.runIf(process.platform === "win32")(
  "restores a sparse old target and its named allocation after failed exclusive publication",
  async () => {
    const bytes = Buffer.alloc(524288);
    bytes[0] = 17;
    bytes[bytes.length - 1] = 42;
    await fs.writeFile(file("source"), "keep new source");
    await fs.writeFile(file("target"), bytes);
    await fs.writeFile(file("target") + ":sparse", bytes);
    const run = promisify(execFile);
    for (const filename of [file("target"), file("target") + ":sparse"]) {
      await run("fsutil.exe", ["sparse", "setflag", filename], {
        windowsHide: true,
      });
      await run(
        "fsutil.exe",
        ["sparse", "setrange", filename, "65536", "327680"],
        { windowsHide: true }
      );
    }
    const allocation = async (filename: string) =>
      (
        await run("fsutil.exe", ["sparse", "queryrange", filename], {
          windowsHide: true,
        })
      ).stdout;
    const main = await allocation(file("target")),
      named = await allocation(file("target") + ":sparse");
    let failed = false;
    vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
      if (
        !failed &&
        String(from).endsWith(".tmp") &&
        String(to) === file("target")
      ) {
        failed = true;
        throw Error("Injected sparse publication failure");
      }
      throw Object.assign(Error("no hardlinks"), { code: "EOPNOTSUPP" });
    });
    await expect(
      invoke("copy_file", {
        sourcePath: file("source"),
        targetPath: file("target"),
        allowOverwrite: true,
      })
    ).rejects.toThrow("Injected sparse publication failure");
    expect(await fs.readFile(file("source"), "utf8")).toBe("keep new source");
    expect(await fs.readFile(file("target"))).toEqual(bytes);
    expect(await fs.readFile(file("target") + ":sparse")).toEqual(bytes);
    expect(await allocation(file("target"))).toBe(main);
    expect(await allocation(file("target") + ":sparse")).toBe(named);
    expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
  }
);
