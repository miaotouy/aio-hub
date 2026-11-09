// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createFileOperatorTool } from "./runtime";
import {
  FileReplacementJournals,
  ReplacementOperation,
  FILE_REPLACEMENT_ROOT,
} from "./transfer-journal";

// Public recovery contracts: real process death preserves source/external edits and restores the old complete target.
let root: string, data: string, files: string;
const stores: FileReplacementJournals[] = [],
  children: ChildProcess[] = [];
const moduleUrl = (name: string) =>
  JSON.stringify(fileURLToPath(new URL(name, import.meta.url)));
const target = (name = "") => path.join(files, "target", name);
async function write(filename: string, text: string) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, text);
}
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-transfer-recovery-"))
  );
  data = path.join(root, "app");
  files = path.join(root, "files");
  await write(path.join(files, "source/a.txt"), "new a");
  await write(path.join(files, "source/b.txt"), "new b");
  await write(target("old.txt"), "old contents");
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const child of children.splice(0))
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "close");
      child.kill("SIGKILL");
      await closed;
    }
  for (const store of stores.splice(0)) await store.close();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-transfer-recovery-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
function store() {
  const value = new FileReplacementJournals(data);
  stores.push(value);
  return value;
}
async function paused(
  phase: string,
  method = "move_file",
  noLinks = false,
  nested = false
) {
  const script = path.join(root, "owner-" + crypto.randomUUID() + ".ts");
  await fs.writeFile(
    script,
    `
    import fs from "node:fs/promises"; import {writeSync} from "node:fs";
    import {createFileOperatorTool} from ${moduleUrl("./runtime.ts")};
    import {FileReplacementJournals,ReplacementOperation} from ${moduleUrl("./transfer-journal.ts")};
    const files=${JSON.stringify(files)},root=${JSON.stringify(data)},stop=${JSON.stringify(phase)},noLinks=${JSON.stringify(noLinks)},destination=${JSON.stringify(path.join(files, ...(nested ? ["new", "deep", "target"] : ["target"])))};
    const pause=(record)=>{writeSync(1,JSON.stringify(record)+"\\n");Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);};
    const begin=FileReplacementJournals.prototype.begin;
    FileReplacementJournals.prototype.begin=async function(...args){const operation=await begin.apply(this,args);if(stop==="accepted")pause(operation.record);return operation;};
    const remember=ReplacementOperation.prototype.remember, phase=ReplacementOperation.prototype.phase;
    ReplacementOperation.prototype.remember=function(bucket,filename,info){
      remember.call(this,bucket,filename,info);
      if ((stop==="parents" && bucket==="parents") ||
          (stop==="staging" && bucket==="staged" && !info.directory) ||
          (stop==="staged-body" && bucket==="staged" && !info.directory && info.size>0) ||
          (stop==="publishing" && bucket==="published" && !info.directory) ||
          (stop==="copied" && bucket==="published" && !info.directory && info.size>0) ||
          (stop==="restoring" && bucket==="rollback" && !info.directory)) pause(this.record);
    };
    const parentsReady=ReplacementOperation.prototype.parentsReady;
    ReplacementOperation.prototype.parentsReady=function(value){parentsReady.call(this,value);if(stop==="parents-ready")pause(this.record);};
    const mkdir=fs.mkdir.bind(fs);
    fs.mkdir=async(...args)=>{const result=await mkdir(...args);if(stop==="unrecorded-parent"&&String(args[0])===files+${JSON.stringify(path.sep + "new")})pause({});return result;};
    ReplacementOperation.prototype.phase=function(value){phase.call(this,value);if(stop===value && ["committed","restored"].includes(value))pause(this.record);};
    const rename=fs.rename.bind(fs),link=fs.link.bind(fs);
    fs.rename=async(from,to)=>{await rename(from,to);if(stop==="displacing" && String(from)===files+${JSON.stringify(path.sep + "target")})pause({directory:String(to).slice(0,-9)});};
    fs.link=async(from,to)=>{
      if(noLinks)throw Object.assign(Error("Hardlinks unavailable"),{code:"EPERM"});
      if (["restoring","restored"].includes(stop) && String(to).endsWith(${JSON.stringify(path.sep + "b.txt")})) throw Error("Injected publication failure");
      await link(from,to);
      if(stop==="unrecorded" && (String(to)===files+${JSON.stringify(path.sep + "target")} || String(to).endsWith(${JSON.stringify(path.sep + "a.txt")})))pause({});
    };
    const open=fs.open.bind(fs);
    fs.open=async(...args)=>{
      if(noLinks&&["restoring","restored"].includes(stop)&&args[1]==="wx+"&&String(args[0]).endsWith(${JSON.stringify(path.sep + "target" + path.sep + "b.txt")}))throw Error("Injected publication failure");
      const handle=await open(...args);
      if(stop==="partial-write"&&args[1]==="wx+"&&String(args[0]).endsWith(".tmp")){
        const write=handle.write.bind(handle);handle.write=async(...params)=>{const result=await write(...params);pause({});return result;};
      }
      if(noLinks&&stop==="copying"&&args[1]==="wx+"&&String(args[0]).includes(${JSON.stringify(path.sep + "target")})){
        const write=handle.write.bind(handle);
        handle.write=async(...params)=>{const result=await write(...params);pause({});return result;};
      }
      return handle;
    };
    const service=createFileOperatorTool(root,{loadPolicy:async()=>({sandboxMode:"whitelist",allowedDirectories:[files],blackListRules:[],maxFileSize:1048576})});
    await service.methods.find(m=>m.metadata.name===${JSON.stringify(method)}).invoke({sourcePath:files+${JSON.stringify(path.sep + "source")},targetPath:destination,...(!["copy_file","move_file"].includes(${JSON.stringify(method)})?{path:destination}:{}),content:"replacement".repeat(stop==="partial-write"?60001:1),search:"original",replace:"replacement",allowOverwrite:true},{taskId:"crash-task",settings:{},signal:new AbortController().signal,reportProgress(){},requestApproval:async()=>{throw Error("Unexpected approval");}});
    throw Error("Missed crash point");
  `,
    "utf8"
  );
  const child = spawn("bun", [script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let output = "",
    errors = "";
  child.stderr!.on("data", (bytes) => {
    errors += bytes;
  });
  const record = await new Promise<Record<string, unknown>>(
    (resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Crash fixture timed out: " + errors)),
        15000
      );
      child.once("error", reject);
      child.once("close", (code) => {
        clearTimeout(timer);
        reject(Error("Fixture exited " + code + errors + output));
      });
      child.stdout!.on("data", (bytes) => {
        output += bytes;
        if (output.includes("\n")) {
          clearTimeout(timer);
          try {
            resolve(JSON.parse(output.split("\n")[0]));
          } catch (error) {
            reject(error);
          }
        }
      });
    }
  );
  return {
    child,
    record,
    async crash() {
      const closed = once(child, "close");
      child.kill("SIGKILL");
      await closed;
    },
  };
}
it.each(["staging", "displacing", "publishing", "restoring", "restored"])(
  "restores a complete old target after Bun dies during %s, then replays the same recovery receipt",
  async (phase) => {
    const owner = await paused(phase);
    await owner.crash();
    const recovery = store(),
      reports = await recovery.recover();
    expect(reports).toHaveLength(1);
    expect(reports[0].error).toMatchObject({
      code: "FILE_TRANSFER_RECOVERED",
      details: { recovery: "rolledBack" },
    });
    expect(await fs.readFile(target("old.txt"), "utf8")).toBe("old contents");
    expect(await fs.readFile(path.join(files, "source/a.txt"), "utf8")).toBe(
      "new a"
    );
    expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
    await recovery.close();
    const next = store();
    expect((await next.recover())[0].error.details).toEqual(
      reports[0].error.details
    );
    await next.acknowledge(reports[0].id);
    await next.close();
    expect(await store().recover()).toEqual([]);
  }
);
it.each(["copy_file", "move_file"])(
  "settles a committed %s without deleting its source on restart",
  async (method) => {
    const owner = await paused("committed", method);
    await owner.crash();
    const reports = await store().recover();
    expect(reports[0].error.code).toBe(
      method === "move_file"
        ? "FILE_MOVE_SOURCE_RETAINED"
        : "FILE_TRANSFER_RECOVERED"
    );
    expect((await fs.readdir(target())).sort()).toEqual(["a.txt", "b.txt"]);
    expect(await fs.readFile(target("b.txt"), "utf8")).toBe("new b");
    expect(await fs.readFile(path.join(files, "source/b.txt"), "utf8")).toBe(
      "new b"
    );
    expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
  }
);
it.each(["foreign-child", "edited-published", "unrecorded"])(
  "preserves %s and the displaced old target when recovery cannot prove ownership",
  async (scenario) => {
    const owner = await paused(
      scenario === "unrecorded" ? "unrecorded" : "publishing"
    );
    await owner.crash();
    if (scenario === "foreign-child")
      await write(target("foreign.txt"), "external");
    if (scenario === "edited-published")
      await write(target("a.txt"), "external edit");
    const report = (await store().recover())[0];
    expect(report.error.code).toBe("FILE_TRANSFER_RECOVERY_REQUIRED");
    const details = report.error.details as { backupPath: string };
    expect(
      await fs.readFile(
        path.join(details.backupPath, "previous/old.txt"),
        "utf8"
      )
    ).toBe("old contents");
    if (scenario === "foreign-child")
      expect(await fs.readFile(target("foreign.txt"), "utf8")).toBe("external");
    else
      expect(await fs.readFile(target("a.txt"), "utf8")).toBe(
        scenario === "edited-published" ? "external edit" : "new a"
      );
    expect(await fs.readFile(path.join(files, "source/a.txt"), "utf8")).toBe(
      "new a"
    );
  }
);
it("restores edits through displaced handles, preserving new children and directory times", async () => {
  const owner = await paused("displacing");
  await owner.crash();
  const directory = (await fs.readdir(files)).find((name) =>
    name.endsWith(".previous")
  )!;
  await write(
    path.join(files, directory, "previous/added.txt"),
    "added externally"
  );
  await write(
    path.join(files, directory, "previous/old.txt"),
    "edited externally"
  );
  const modified = new Date("2020-01-02T03:04:05Z");
  await fs.utimes(path.join(files, directory, "previous"), modified, modified);
  expect((await store().recover())[0].error.code).toBe(
    "FILE_TRANSFER_RECOVERED"
  );
  expect(await fs.readFile(target("added.txt"), "utf8")).toBe(
    "added externally"
  );
  expect(await fs.readFile(target("old.txt"), "utf8")).toBe(
    "edited externally"
  );
  expect(
    Math.abs((await fs.stat(target())).mtimeMs - modified.getTime())
  ).toBeLessThan(2);
});
it("does not take over a living owner or follow a replaced parent after its death", async () => {
  const owner = await paused("displacing");
  expect(await store().recover()).toEqual([]);
  await owner.crash();
  const original = files + "-original";
  await fs.rename(files, original);
  await fs.mkdir(files);
  await write(target("foreign.txt"), "keep parent replacement");
  const reports = await store().recover();
  expect(reports[0].error.code).toBe("FILE_TRANSFER_RECOVERY_REQUIRED");
  expect(await fs.readFile(target("foreign.txt"), "utf8")).toBe(
    "keep parent replacement"
  );
  const holding = (await fs.readdir(original)).find((name) =>
    name.endsWith(".previous")
  )!;
  expect(
    await fs.readFile(path.join(original, holding, "previous/old.txt"), "utf8")
  ).toBe("old contents");
});
it("rejects a malformed journal path without touching external data", async () => {
  const owner = await paused("displacing");
  await owner.crash();
  const db = new DatabaseSync(
    path.join(data, FILE_REPLACEMENT_ROOT, "journal.sqlite")
  );
  db.prepare("UPDATE replacements SET record=json_set(record,'$.stage',?)").run(
    target("old.txt")
  );
  db.close();
  await expect(store().recover()).rejects.toMatchObject({
    code: "FILE_RECOVERY_JOURNAL_INVALID",
  });
  expect(await fs.readFile(path.join(files, "source/a.txt"), "utf8")).toBe(
    "new a"
  );
});

it("resumes recovery after a second real owner dies while restoring the old target", async () => {
  const owner = await paused("publishing");
  await owner.crash();
  const script = path.join(root, "recover-owner.ts");
  await fs.writeFile(
    script,
    `
    import {writeSync} from "node:fs";
    import {FileReplacementJournals,ReplacementOperation} from ${moduleUrl("./transfer-journal.ts")};
    const remember=ReplacementOperation.prototype.remember;
    ReplacementOperation.prototype.remember=function(bucket,filename,info){remember.call(this,bucket,filename,info);if(bucket==="rollback"&&!info.directory){writeSync(1,"paused\\n");Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);}};
    await new FileReplacementJournals(${JSON.stringify(data)}).recover();
  `,
    "utf8"
  );
  const second = spawn("bun", [script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(second);
  await Promise.race([
    once(second.stdout!, "data"),
    once(second, "close").then(() => {
      throw Error("Recovery exited early");
    }),
  ]);
  const closed = once(second, "close");
  second.kill("SIGKILL");
  await closed;
  expect((await store().recover())[0].error.code).toBe(
    "FILE_TRANSFER_RECOVERED"
  );
  expect(await fs.readFile(target("old.txt"), "utf8")).toBe("old contents");
  expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
});
it.each(["directory-to-file", "file-to-directory"])(
  "recovers a displaced %s target",
  async (direction) => {
    if (direction === "directory-to-file") {
      await fs.rm(path.join(files, "source"), { recursive: true });
      await write(path.join(files, "source"), "new file");
    } else {
      await fs.rm(target(), { recursive: true });
      await write(target(), "old file");
    }
    const owner = await paused("displacing");
    await owner.crash();
    expect((await store().recover())[0].error.code).toBe(
      "FILE_TRANSFER_RECOVERED"
    );
    expect(
      await fs.readFile(
        direction === "directory-to-file" ? target("old.txt") : target(),
        "utf8"
      )
    ).toBe(direction === "directory-to-file" ? "old contents" : "old file");
  }
);
it("preserves a changed old backup after the new target commits", async () => {
  const owner = await paused("committed");
  await owner.crash();
  const directory = (await fs.readdir(files)).find((name) =>
    name.endsWith(".previous")
  )!;
  await write(
    path.join(files, directory, "previous/old.txt"),
    "late external change"
  );
  const report = (await store().recover())[0];
  expect(report.error.code).toBe("FILE_TRANSFER_RECOVERY_REQUIRED");
  expect(
    await fs.readFile(path.join(files, directory, "previous/old.txt"), "utf8")
  ).toBe("late external change");
  expect(await fs.readFile(target("a.txt"), "utf8")).toBe("new a");
});

it("blocks an overlapping operation from a second living owner without touching its displaced target", async () => {
  const owner = await paused("displacing");
  const tool = createFileOperatorTool(data, {
    loadPolicy: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [files],
      blackListRules: [],
      maxFileSize: 1048576,
    }),
  });
  try {
    await expect(
      tool.methods
        .find((method) => method.metadata.name === "copy_file")!
        .invoke(
          {
            sourcePath: path.join(files, "source"),
            targetPath: target(),
            allowOverwrite: true,
          },
          {
            taskId: "second-task",
            signal: new AbortController().signal,
            settings: {},
            reportProgress() {},
            requestApproval: async () => {
              throw Error("Unexpected approval");
            },
          }
        )
    ).rejects.toMatchObject({ code: "FILE_TRANSFER_ACTIVE" });
    expect(
      await fs.stat(target()).then(
        () => true,
        () => false
      )
    ).toBe(false);
    expect(await fs.readFile(path.join(files, "source/a.txt"), "utf8")).toBe(
      "new a"
    );
  } finally {
    await tool.dispose?.();
    await owner.crash();
  }
});

// New destinations have no old tree to restore; their owned partial publication must be withdrawn after death.
it.each([
  ["directory", "staging"],
  ["directory", "publishing"],
  ["directory", "committed"],
  ["file", "staging"],
  ["file", "publishing"],
  ["file", "committed"],
])(
  "recovers a new %s destination after an interrupted %s phase",
  async (kind, phase) => {
    await fs.rm(target(), { recursive: true });
    if (kind === "file") {
      await fs.rm(path.join(files, "source"), { recursive: true });
      await write(path.join(files, "source"), "new file");
    }
    const method =
      kind === "file" && phase === "committed" ? "copy_file" : "move_file";
    const owner = await paused(phase, method);
    await owner.crash();
    const report = (await store().recover())[0];
    expect(report.error.code).toBe(
      phase === "committed" && method === "move_file"
        ? "FILE_MOVE_SOURCE_RETAINED"
        : "FILE_TRANSFER_RECOVERED"
    );
    expect(
      await fs.readFile(
        path.join(files, kind === "file" ? "source" : "source/a.txt"),
        "utf8"
      )
    ).toBe(kind === "file" ? "new file" : "new a");
    if (phase === "committed")
      expect(
        await fs.readFile(kind === "file" ? target() : target("b.txt"), "utf8")
      ).toBe(kind === "file" ? "new file" : "new b");
    expect((await fs.readdir(files)).sort()).toEqual(
      phase === "committed" ? ["source", "target"] : ["source"]
    );
  }
);
it.each(["accepted", "displacing", "publishing", "committed"])(
  "recovers an existing single file after Bun dies during %s",
  async (phase) => {
    await fs.rm(path.join(files, "source"), { recursive: true });
    await write(path.join(files, "source"), "replacement file");
    await fs.rm(target(), { recursive: true });
    await write(target(), "original file");
    const owner = await paused(phase);
    await owner.crash();
    const report = (await store().recover())[0];
    expect(report.error.code).toBe(
      phase === "committed"
        ? "FILE_MOVE_SOURCE_RETAINED"
        : "FILE_TRANSFER_RECOVERED"
    );
    expect(await fs.readFile(target(), "utf8")).toBe(
      phase === "committed" ? "replacement file" : "original file"
    );
    expect(await fs.readFile(path.join(files, "source"), "utf8")).toBe(
      "replacement file"
    );
    expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
  }
);
it("preserves an edited new destination and reports its path after the owner dies", async () => {
  await fs.rm(target(), { recursive: true });
  const owner = await paused("publishing");
  await owner.crash();
  await write(target("a.txt"), "external content");
  const report = (await store().recover())[0];
  expect(report.error).toMatchObject({
    code: "FILE_TRANSFER_RECOVERY_REQUIRED",
    details: { targetPath: target() },
  });
  expect(await fs.readFile(target("a.txt"), "utf8")).toBe("external content");
  expect(await fs.readFile(path.join(files, "source/a.txt"), "utf8")).toBe(
    "new a"
  );
});
it("continues a replacement journal written before the new-destination field existed", async () => {
  const owner = await paused("displacing");
  await owner.crash();
  const db = new DatabaseSync(
    path.join(data, FILE_REPLACEMENT_ROOT, "journal.sqlite")
  );
  db.exec("UPDATE replacements SET record=json_remove(record,'$.hadTarget')");
  db.close();
  expect((await store().recover())[0].error.code).toBe(
    "FILE_TRANSFER_RECOVERED"
  );
  expect(await fs.readFile(target("old.txt"), "utf8")).toBe("old contents");
});
it("keeps a single-file target untouched when initial journal capture fails and permits a later retry", async () => {
  await fs.rm(path.join(files, "source"), { recursive: true });
  await write(path.join(files, "source"), "replacement");
  await fs.rm(target(), { recursive: true });
  await write(target(), "original");
  const tool = createFileOperatorTool(data, {
    loadPolicy: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [files],
      blackListRules: [],
      maxFileSize: 1048576,
    }),
  });
  const invoke = () =>
    tool.methods
      .find((method) => method.metadata.name === "copy_file")!
      .invoke(
        {
          sourcePath: path.join(files, "source"),
          targetPath: target(),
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
  try {
    const persist = vi
      .spyOn(ReplacementOperation.prototype, "remember")
      .mockImplementationOnce(() => {
        throw Object.assign(Error("Journal is full"), { code: "SQLITE_FULL" });
      });
    await expect(invoke()).rejects.toMatchObject({ code: "SQLITE_FULL" });
    persist.mockRestore();
    expect(await fs.readFile(target(), "utf8")).toBe("original");
    await invoke();
    expect(await fs.readFile(target(), "utf8")).toBe("replacement");
    expect(await fs.readFile(path.join(files, "source"), "utf8")).toBe(
      "replacement"
    );
    expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
  } finally {
    await tool.dispose?.();
  }
});

it("retains a new single file created immediately before its publication checkpoint", async () => {
  await fs.rm(target(), { recursive: true });
  await fs.rm(path.join(files, "source"), { recursive: true });
  await write(path.join(files, "source"), "new file");
  const owner = await paused("unrecorded");
  await owner.crash();
  const report = (await store().recover())[0];
  expect(report.error).toMatchObject({
    code: "FILE_TRANSFER_RECOVERY_REQUIRED",
    details: { sourcePath: path.join(files, "source"), targetPath: target() },
  });
  expect(await fs.readFile(target(), "utf8")).toBe("new file");
  expect(await fs.readFile(path.join(files, "source"), "utf8")).toBe(
    "new file"
  );
});

it("keeps a previous single file when a concurrent target occupies the publication window", async () => {
  await fs.rm(path.join(files, "source"), { recursive: true });
  await write(path.join(files, "source"), "replacement");
  await fs.rm(target(), { recursive: true });
  await write(target(), "original");
  const tool = createFileOperatorTool(data, {
    loadPolicy: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [files],
      blackListRules: [],
      maxFileSize: 1048576,
    }),
  });
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    if (String(to) === target() && String(from).endsWith(".tmp"))
      await write(target(), "external replacement");
    await link(from, to);
  });
  try {
    const failure = await Promise.resolve(
      tool.methods
        .find((method) => method.metadata.name === "move_file")!
        .invoke(
          {
            sourcePath: path.join(files, "source"),
            targetPath: target(),
            allowOverwrite: true,
          },
          {
            taskId: "concurrent-file",
            signal: new AbortController().signal,
            settings: {},
            reportProgress() {},
            requestApproval: async () => {
              throw Error("Unexpected approval");
            },
          }
        )
    ).catch((error) => error);
    expect(failure).toMatchObject({
      code: "FILE_REPLACE_BACKUP_RETAINED",
      details: { targetPath: target() },
    });
    expect(
      await fs.readFile(
        path.join(failure.details.backupPath, "previous"),
        "utf8"
      )
    ).toBe("original");
    expect(await fs.readFile(target(), "utf8")).toBe("external replacement");
    expect(await fs.readFile(path.join(files, "source"), "utf8")).toBe(
      "replacement"
    );
  } finally {
    await tool.dispose?.();
  }
});

it.each(["publishing", "copied", "committed", "restoring"])(
  "recovers a linkless-volume transfer after Bun dies during %s",
  async (phase) => {
    // A restoring interruption needs a failed later publication, while recovery itself uses exclusive copies.
    const owner = await paused(phase, "move_file", true);
    await owner.crash();
    const noLinks = vi
      .spyOn(fs, "link")
      .mockRejectedValue(
        Object.assign(Error("Hardlinks unavailable"), { code: "EPERM" })
      );
    const report = (await store().recover())[0];
    expect(report.error.code).toBe(
      phase === "committed"
        ? "FILE_MOVE_SOURCE_RETAINED"
        : "FILE_TRANSFER_RECOVERED"
    );
    expect(
      await fs.readFile(
        phase === "committed" ? target("a.txt") : target("old.txt"),
        "utf8"
      )
    ).toBe(phase === "committed" ? "new a" : "old contents");
    expect(await fs.readFile(path.join(files, "source/a.txt"), "utf8")).toBe(
      "new a"
    );
    expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
    noLinks.mockRestore();
  }
);
it("retains an unverified partial exclusive copy after a real owner dies while writing", async () => {
  await fs.writeFile(path.join(files, "source/a.txt"), Buffer.alloc(600001, 7));
  const owner = await paused("copying", "move_file", true);
  await owner.crash();
  vi.spyOn(fs, "link").mockRejectedValue(
    Object.assign(Error("Hardlinks unavailable"), { code: "EPERM" })
  );
  const report = (await store().recover())[0];
  expect(report.error.code).toBe("FILE_TRANSFER_RECOVERY_REQUIRED");
  const { backupPath } = report.error.details as { backupPath: string };
  expect(
    await fs.readFile(path.join(backupPath, "previous/old.txt"), "utf8")
  ).toBe("old contents");
  expect((await fs.stat(target("a.txt"))).size).toBeGreaterThan(0);
  expect(await fs.stat(path.join(files, "source/a.txt"))).toMatchObject({
    size: 600001,
  });
});

// A review consumes only this task's settled report, even if another process is still handling a newer operation.
it("acknowledges a task's settled reports while leaving active journals and retained files available", async () => {
  const first = await paused("committed");
  await first.crash();
  const recovery = store();
  const report = (await recovery.recover())[0];
  expect(report.error.code).toBe("FILE_MOVE_SOURCE_RETAINED");
  const active = await paused("staging");
  await recovery.acknowledgeTask("unrelated-task");
  const db = new DatabaseSync(
    path.join(data, FILE_REPLACEMENT_ROOT, "journal.sqlite")
  );
  try {
    expect(db.prepare("SELECT count(*) AS n FROM replacements").get()?.n).toBe(
      2
    );
    await recovery.acknowledgeTask(report.taskId);
    await recovery.acknowledgeTask(report.taskId);
    const remaining = db.prepare("SELECT record FROM replacements").all();
    expect(remaining).toHaveLength(1);
    expect(JSON.parse(String(remaining[0].record))).toMatchObject({
      phase: "staging",
      pid: active.child.pid,
    });
    expect(
      db
        .prepare("SELECT 1 FROM replacement_entries WHERE operation_id=?")
        .get(report.id)
    ).toBeUndefined();
    expect(await fs.readFile(target("a.txt"), "utf8")).toBe("new a");
    expect(await fs.readFile(path.join(files, "source/a.txt"), "utf8")).toBe(
      "new a"
    );
  } finally {
    db.close();
    await active.crash();
  }
});

// Missing target parents are part of the operation: a real owner crash unwinds only checkpointed empty directories.
it.each(["accepted", "parents", "parents-ready", "staging", "publishing"])(
  "recovers newly created parents after a real Bun owner dies at %s",
  async (phase) => {
    const owner = await paused(phase, "move_file", false, true);
    await owner.crash();
    const recovery = store(),
      reports = await recovery.recover();
    expect(reports).toHaveLength(1);
    expect(reports[0].error).toMatchObject({
      code: "FILE_TRANSFER_RECOVERED",
      details: {
        recovery: "rolledBack",
        parentPaths: [path.join(files, "new"), path.join(files, "new/deep")],
      },
    });
    expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
    expect(await fs.readFile(path.join(files, "source/a.txt"), "utf8")).toBe(
      "new a"
    );
    expect(await fs.readFile(target("old.txt"), "utf8")).toBe("old contents");
    await recovery.close();
    expect((await store().recover())[0].error.details).toEqual(
      reports[0].error.details
    );
  }
);
it("preserves committed target parents and remaining source files after a real Bun crash", async () => {
  const owner = await paused("committed", "move_file", false, true);
  await owner.crash();
  const reports = await store().recover();
  expect(reports[0].error.code).toBe("FILE_MOVE_SOURCE_RETAINED");
  expect(
    await fs.readFile(path.join(files, "new/deep/target/a.txt"), "utf8")
  ).toBe("new a");
  expect(await fs.readFile(path.join(files, "source/b.txt"), "utf8")).toBe(
    "new b"
  );
});
it("preserves a parent created immediately before its missing checkpoint and reports its exact paths", async () => {
  const owner = await paused("unrecorded-parent", "move_file", false, true);
  await owner.crash();
  const reports = await store().recover();
  expect(reports[0].error).toMatchObject({
    code: "FILE_TRANSFER_RECOVERY_REQUIRED",
    details: {
      parentPaths: [path.join(files, "new"), path.join(files, "new/deep")],
    },
  });
  expect(await fs.readdir(path.join(files, "new"))).toEqual([]);
  expect(await fs.readFile(path.join(files, "source/a.txt"), "utf8")).toBe(
    "new a"
  );
});
it("preserves external additions in a created parent while withdrawing its incomplete target", async () => {
  const owner = await paused("publishing", "move_file", false, true);
  await owner.crash();
  await write(path.join(files, "new/external.txt"), "external contents");
  const reports = await store().recover();
  expect(reports[0].error.code).toBe("FILE_TRANSFER_RECOVERY_REQUIRED");
  expect(await fs.readdir(path.join(files, "new"))).toEqual(["external.txt"]);
  expect(await fs.readFile(path.join(files, "new/external.txt"), "utf8")).toBe(
    "external contents"
  );
  expect(await fs.readFile(path.join(files, "source/a.txt"), "utf8")).toBe(
    "new a"
  );
});
it("leaves a replaced provisional parent and its displaced original tree untouched during startup", async () => {
  const owner = await paused("parents-ready", "move_file", false, true);
  await owner.crash();
  await fs.rename(path.join(files, "new"), path.join(files, "displaced"));
  await write(path.join(files, "new/deep/external.txt"), "external contents");
  const reports = await store().recover();
  expect(reports[0].error.code).toBe("FILE_TRANSFER_RECOVERY_REQUIRED");
  expect(await fs.readdir(path.join(files, "displaced"))).toEqual(["deep"]);
  expect(
    await fs.readFile(path.join(files, "new/deep/external.txt"), "utf8")
  ).toBe("external contents");
});

// A second crash while pruning parents must resume from the surviving prefix without requiring the removed deepest parent.
it.each(["move_file", "create_directory"])(
  "resumes %s after a recovery process dies just after removing the deepest created parent",
  async (method) => {
    const owner = await paused(
      method === "create_directory" ? "parents-ready" : "staging",
      method,
      false,
      true
    );
    await owner.crash();
    const script = path.join(root, "prune-parent-owner.ts");
    await fs.writeFile(
      script,
      `
    import fs from "node:fs/promises";
    import {FileReplacementJournals} from ${moduleUrl("./transfer-journal.ts")};
    const rmdir=fs.rmdir.bind(fs);
    fs.rmdir=async(...args)=>{const result=await rmdir(...args);if(String(args[0])===${JSON.stringify(path.join(files, "new/deep"))})process.exit(73);return result;};
    await new FileReplacementJournals(${JSON.stringify(data)}).recover();
  `,
      "utf8"
    );
    const child = spawn("bun", [script], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let errors = "";
    child.stderr!.on("data", (data) => {
      errors += data;
    });
    const [code] = await once(child, "close");
    expect(code, errors).toBe(73);
    expect(await fs.readdir(path.join(files, "new"))).toEqual([]);
    const reports = await store().recover();
    expect(reports[0].error.code).toBe("FILE_TRANSFER_RECOVERED");
    expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
    expect(await fs.readFile(path.join(files, "source/b.txt"), "utf8")).toBe(
      "new b"
    );
  }
);

// A corrupted creation plan must never authorize deletion of an existing ancestor outside its planned chain.
it("rejects a corrupted parent creation chain before touching any existing directory", async () => {
  const owner = await paused("parents-ready", "move_file", false, true);
  await owner.crash();
  const db = new DatabaseSync(
    path.join(data, FILE_REPLACEMENT_ROOT, "journal.sqlite")
  );
  try {
    db.prepare(
      "UPDATE replacements SET record=json_set(record,'$.parentCreation.paths[0]',?)"
    ).run(files);
  } finally {
    db.close();
  }
  await expect(store().recover()).rejects.toMatchObject({
    code: "FILE_RECOVERY_JOURNAL_INVALID",
  });
  expect(await fs.readdir(path.join(files, "new"))).toEqual(["deep"]);
  expect(await fs.readFile(target("old.txt"), "utf8")).toBe("old contents");
  expect(await fs.readFile(path.join(files, "source/a.txt"), "utf8")).toBe(
    "new a"
  );
});

// Editing shares the complete file transaction: before commit the original is restored, after commit the accepted body remains.
it.each([
  "accepted",
  "staging",
  "staged-body",
  "displacing",
  "publishing",
  "committed",
])(
  "recovers an interrupted existing-file write at %s without losing the original or replaying an edit",
  async (phase) => {
    await fs.rm(target(), { recursive: true });
    await fs.writeFile(target(), "original");
    const owner = await paused(phase, "write_file");
    await owner.crash();
    const reports = await store().recover();
    expect(reports[0].error).toMatchObject({
      code: "FILE_TRANSFER_RECOVERED",
      details: { recovery: phase === "committed" ? "published" : "rolledBack" },
    });
    expect(await fs.readFile(target(), "utf8")).toBe(
      phase === "committed" ? "replacement" : "original"
    );
    expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
  }
);
it.each(["append_file", "apply_diff"])(
  "restores the original after a real %s owner dies during publication",
  async (method) => {
    await fs.rm(target(), { recursive: true });
    await fs.writeFile(target(), "original");
    const owner = await paused("publishing", method);
    await owner.crash();
    expect((await store().recover())[0].error.code).toBe(
      "FILE_TRANSFER_RECOVERED"
    );
    expect(await fs.readFile(target(), "utf8")).toBe("original");
  }
);
it("recovers a new nested-file write and prunes its created parents after a real crash", async () => {
  const owner = await paused("publishing", "write_file", false, true);
  await owner.crash();
  const reports = await store().recover();
  expect(reports[0].error).toMatchObject({
    code: "FILE_TRANSFER_RECOVERED",
    details: {
      parentPaths: [path.join(files, "new"), path.join(files, "new/deep")],
    },
  });
  expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
});
it("keeps a write's unverified stage and original file after a real partial-body crash", async () => {
  await fs.rm(target(), { recursive: true });
  await fs.writeFile(target(), "original");
  const owner = await paused("partial-write", "write_file");
  await owner.crash();
  const reports = await store().recover();
  expect(reports[0].error.code).toBe("FILE_TRANSFER_RECOVERY_REQUIRED");
  expect(await fs.readFile(target(), "utf8")).toBe("original");
  const details = reports[0].error.details as { stagePath: string };
  expect((await fs.stat(details.stagePath)).size).toBeGreaterThan(0);
});

// Directory creation owns its complete absent chain, including the requested leaf.
it.each(["accepted", "parents", "parents-ready", "committed"])(
  "recovers a real directory creation interrupted at %s",
  async (phase) => {
    const owner = await paused(phase, "create_directory", false, true);
    await owner.crash();
    if (phase === "committed")
      await fs.writeFile(
        path.join(files, "new/deep/target/kept.txt"),
        "published content"
      );
    const reports = await store().recover();
    expect(reports).toHaveLength(1);
    expect(reports[0].error).toMatchObject({
      code: "FILE_TRANSFER_RECOVERED",
      details: { recovery: phase === "committed" ? "published" : "rolledBack" },
    });
    if (phase === "committed")
      expect(
        (await fs.stat(path.join(files, "new/deep/target"))).isDirectory()
      ).toBe(true);
    else expect((await fs.readdir(files)).sort()).toEqual(["source", "target"]);
    if (phase === "committed")
      expect(
        await fs.readFile(path.join(files, "new/deep/target/kept.txt"), "utf8")
      ).toBe("published content");
  }
);
it("keeps an unrecorded directory after a real creation owner exits", async () => {
  const owner = await paused(
    "unrecorded-parent",
    "create_directory",
    false,
    true
  );
  await owner.crash();
  expect((await store().recover())[0].error.code).toBe(
    "FILE_TRANSFER_RECOVERY_REQUIRED"
  );
  expect((await fs.stat(path.join(files, "new"))).isDirectory()).toBe(true);
});
it("retains new external contents in an interrupted directory creation", async () => {
  const owner = await paused("parents-ready", "create_directory", false, true);
  const filename = path.join(files, "new/deep/target/foreign.txt");
  await fs.writeFile(filename, "external");
  await owner.crash();
  const reports = await store().recover();
  expect(reports[0].error).toMatchObject({
    code: "FILE_TRANSFER_RECOVERY_REQUIRED",
    details: { targetPath: path.join(files, "new/deep/target") },
  });
  expect(await fs.readFile(filename, "utf8")).toBe("external");
});
it("rejects a corrupted directory creation chain before cleaning physical paths", async () => {
  const owner = await paused("parents-ready", "create_directory", false, true);
  await owner.crash();
  const db = new DatabaseSync(
    path.join(data, "backend/file-replacements/journal.sqlite")
  );
  try {
    const row = db.prepare("SELECT id,record FROM replacements").get()!;
    const record = JSON.parse(String(row.record));
    record.parentCreation.paths.pop();
    db.prepare("UPDATE replacements SET record=? WHERE id=?").run(
      JSON.stringify(record),
      row.id
    );
  } finally {
    db.close();
  }
  await expect(store().recover()).rejects.toMatchObject({
    code: "FILE_RECOVERY_JOURNAL_INVALID",
  });
  expect(
    (await fs.stat(path.join(files, "new/deep/target"))).isDirectory()
  ).toBe(true);
});
