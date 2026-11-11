// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { FileReplacementJournals } from "../file-operator/transfer-journal";
import { RepositoryFileTransaction, REPOSITORY_RESTORE_ROOT } from "./files";
let root: string, db: DatabaseSync, transaction: RepositoryFileTransaction;
const encoder = new TextEncoder();
const file = (relative: string, content: string | Uint8Array) => ({
  relative,
  content: typeof content === "string" ? encoder.encode(content) : content,
});
const read = (relative: string) =>
  fs.readFile(path.join(root, relative), "utf8");
async function seed(relative: string, content: string) {
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
}
function commit(id: string) {
  db.prepare("INSERT INTO receipts VALUES(?)").run(id);
  return "receipt";
}
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-config-files-"))
  );
  db = new DatabaseSync(path.join(root, "witness.sqlite"));
  db.exec("CREATE TABLE receipts(id TEXT PRIMARY KEY)");
  transaction = new RepositoryFileTransaction(
    root,
    async (id) => !!db.prepare("SELECT id FROM receipts WHERE id=?").get(id)
  );
});
afterEach(async () => {
  await transaction.close();
  db.close();
  vi.restoreAllMocks();
  if (
    path.dirname(root) !== (await fs.realpath(os.tmpdir())) ||
    !path.basename(root).startsWith("aio-config-files-")
  )
    throw Error("Unexpected fixture root");
  await fs.rm(root, { recursive: true, force: true });
});
// Protect all-file publication before the database commit and physical compensation after failure.
it("publishes all configuration and binary files before committing and cleans before-images after the receipt", async () => {
  await seed("module/a.json", "old-a");
  await seed("module/b.bin", "old-b");
  const result = await transaction.run(
    "restore",
    [
      file("module/a.json", "new-a"),
      file("module/b.bin", new Uint8Array([0, 255, 1])),
      file("new/deep/a.txt", "new"),
      file("new/deep/b.txt", "sibling"),
    ],
    false,
    async () => {
      expect(await read("module/a.json")).toBe("new-a");
      expect(await fs.readFile(path.join(root, "module/b.bin"))).toEqual(
        Buffer.from([0, 255, 1])
      );
      expect(await read("new/deep/b.txt")).toBe("sibling");
      expect(
        (await fs.readdir(path.join(root, "module"))).some((name) =>
          name.endsWith(".previous")
        )
      ).toBe(true);
      return commit("restore");
    }
  );
  expect(result).toEqual({ value: "receipt", fileCount: 4, mergedCount: 0 });
  expect((await fs.readdir(path.join(root, "module"))).sort()).toEqual([
    "a.json",
    "b.bin",
  ]);
  const journal = new DatabaseSync(
    path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite")
  );
  try {
    expect(
      journal.prepare("SELECT COUNT(*) AS count FROM replacements").get()?.count
    ).toBe(0);
  } finally {
    journal.close();
  }
});
it("rolls back every published file and shared newly created parents when the database commit fails", async () => {
  await seed("module/a", "old-a");
  await seed("module/b", "old-b");
  const error = Error("database rejected");
  await expect(
    transaction.run(
      "rollback",
      [
        file("module/a", "new-a"),
        file("module/b", "new-b"),
        file("new/deep/a", "new"),
        file("new/deep/b", "sibling"),
      ],
      false,
      async () => {
        throw error;
      }
    )
  ).rejects.toBe(error);
  expect(await read("module/a")).toBe("old-a");
  expect(await read("module/b")).toBe("old-b");
  await expect(fs.stat(path.join(root, "new"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect((await fs.readdir(path.join(root, "module"))).sort()).toEqual([
    "a",
    "b",
  ]);
});
it("uses the durable receipt when the database committed but its response failed", async () => {
  await seed("module/a", "old");
  const error = Error("reopen failed");
  await expect(
    transaction.run("committed", [file("module/a", "new")], false, async () => {
      commit("committed");
      throw error;
    })
  ).rejects.toBe(error);
  expect(await read("module/a")).toBe("new");
  expect(await fs.readdir(path.join(root, "module"))).toEqual(["a"]);
});
it("rejects an unsaved database result and compensates the file group", async () => {
  await seed("module/a", "old");
  await expect(
    transaction.run(
      "unsaved",
      [file("module/a", "new")],
      false,
      async () => "response"
    )
  ).rejects.toMatchObject({ code: "REPOSITORY_COMMIT_NOT_SAVED" });
  expect(await read("module/a")).toBe("old");
});
it("preflights every target and rejects duplicate, overlapping and reserved paths before publication", async () => {
  await seed("module/a", "old");
  const action = vi.fn();
  for (const files of [
    [file("module/a", "new"), file("MODULE/A", "dup")],
    [file("module/a", "new"), file("module/a/child", "overlap")],
    [file("module/a", "new"), file("backend/tool-runtime.sqlite", "bad")],
    [
      file("module/a", "new"),
      file("tmp/agent-asset-inputs/pending.bin", "bad"),
    ],
    [file("module/a", "new"), file("recall/recall.db-wal", "journal")],
    [
      file("module/a", "new"),
      file("recall/recall-vectors.db-shm/payload", "journal"),
    ],
    [
      file("module/a", "new"),
      file("recall/backup-staging/session/file", "private"),
    ],
    [
      file("module/a", "new"),
      file("knowledge/knowledge_meta.db-wal", "journal"),
    ],
    [
      file("module/a", "new"),
      file("knowledge/libraries/fixture.kdb-shm/payload", "journal"),
    ],
    [
      file("module/a", "new"),
      file("web-distillery/cookie-profiles.json.lock/payload", "bad"),
    ],
    [
      file("module/a", "new"),
      file("backend/plugins/package-transactions/owned.json", "bad"),
    ],
    [
      file("module/a", "new"),
      file(".plugin-install/package-prepared/manifest.json", "bad"),
    ],
    [
      file("module/a", "new"),
      file("backend/repository-restores/journal.sqlite", "bad"),
    ],
  ]) {
    expect(() => transaction.run("invalid", files, false, action)).toThrow();
    expect(await read("module/a")).toBe("old");
  }
  expect(action).not.toHaveBeenCalled();
});
it("keeps legacy JSON merge behavior, array identity and raw malformed bytes", async () => {
  await seed(
    "module/a.json",
    '{"kept":true,"array":[{"id":1}],"nested":{"a":1}}'
  );
  await seed("module/raw.json", "valid old value");
  const malformed = new Uint8Array([0xff, 0x00, 0xfe]);
  const result = await transaction.run(
    "merge",
    [
      file(
        "module/a.json",
        '{"array":[{"id":1},{"id":2}],"nested":{"b":2},"__proto__":{"safe":true}}'
      ),
      file("module/raw.json", malformed),
    ],
    true,
    async () => commit("merge")
  );
  expect(JSON.parse(await read("module/a.json"))).toEqual({
    kept: true,
    array: [{ id: 1 }, { id: 2 }],
    nested: { a: 1, b: 2 },
    ["__proto__"]: { safe: true },
  });
  expect(await fs.readFile(path.join(root, "module/raw.json"))).toEqual(
    Buffer.from(malformed)
  );
  expect(result.mergedCount).toBe(1);
});
it("retains third-party edits and old content for manual recovery instead of overwriting them", async () => {
  await seed("module/a", "old");
  await expect(
    transaction.run("external", [file("module/a", "new")], false, async () => {
      await seed("module/a", "external edit");
      throw Error("failed commit");
    })
  ).rejects.toMatchObject({ code: "REPOSITORY_FILE_RECOVERY_REQUIRED" });
  expect(await read("module/a")).toBe("external edit");
  const backup = (await fs.readdir(path.join(root, "module"))).find((name) =>
    name.endsWith(".previous")
  )!;
  expect(await read("module/" + backup + "/previous")).toBe("old");
  await expect(
    transaction.run("later", [file("module/b", "later")], false, async () =>
      commit("later")
    )
  ).rejects.toMatchObject({ code: "REPOSITORY_FILE_RECOVERY_REQUIRED" });
});
it("preserves fixed accepted bytes and refuses concurrent owners until the original scope finishes", async () => {
  let release!: () => void, entered!: () => void;
  const hold = new Promise<void>((done) => {
      release = done;
    }),
    ready = new Promise<void>((done) => {
      entered = done;
    });
  const content = encoder.encode("accepted");
  const running = transaction.run(
    "first",
    [file("module/a", content)],
    false,
    async () => {
      entered();
      await hold;
      return commit("first");
    }
  );
  content.fill(0);
  await ready;
  const other = new RepositoryFileTransaction(root, async () => false);
  try {
    await expect(
      other.run(
        "other",
        [file("other/a", "competing")],
        false,
        async () => null
      )
    ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
  } finally {
    release();
    await running;
    await other.close();
  }
  expect(await read("module/a")).toBe("accepted");
});
it("blocks startup when a live journal owner remains after the outer lock is lost", async () => {
  const journals = new FileReplacementJournals(root, {
    directory: REPOSITORY_RESTORE_ROOT,
    committed: async () => false,
  });
  const stat = await fs.stat(root);
  const operation = await journals.begin({
    taskId: "live-owner",
    method: "write_file",
    source: path.join(root, "config.json"),
    target: path.join(root, "config.json"),
    hadTarget: false,
    parent: {
      dev: stat.dev,
      ino: stat.ino,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      atimeMs: stat.atimeMs,
      mode: stat.mode,
      directory: true,
    },
  });
  try {
    await expect(transaction.initialize()).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
    expect(await transaction.inspectRecovery()).toMatchObject([
      { retryable: false },
    ]);
    await expect(transaction.retryRecovery()).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
    operation.finish();
    await expect(transaction.retryRecovery()).resolves.toEqual([]);
    await expect(transaction.initialize()).resolves.toBeUndefined();
  } finally {
    await journals.close();
  }
});

// Real Bun process exit: persisted file identities must converge using the SQLite commit witness.
it.each(["publishing", "before-commit", "committed", "cleanup", "rollback"])(
  "recovers a multi-file restore after process exit at %s",
  async (phase) => {
    await seed("module/a", "old-a");
    await seed("module/b", "old-b");
    await transaction.close();
    const script = path.join(root, "crash.mjs");
    const modulePath = (relative: string) =>
      fileURLToPath(new URL(relative, import.meta.url));
    await fs.writeFile(
      script,
      [
        'import {Database} from "bun:sqlite";',
        'import {writeFileSync} from "node:fs";',
        "import {RepositoryFileTransaction} from " +
          JSON.stringify(modulePath("./files.ts")) +
          ";",
        "import {ReplacementOperation} from " +
          JSON.stringify(modulePath("../file-operator/transfer-journal.ts")) +
          ";",
        "const root=" +
          JSON.stringify(root) +
          ",phase=" +
          JSON.stringify(phase) +
          ";",
        'const db=new Database(root+"/witness.sqlite"), original=ReplacementOperation.prototype.phase;let count=0;const crash=()=>{writeFileSync(root+"/crash-point",phase);process.kill(process.pid,"SIGKILL");};',
        'ReplacementOperation.prototype.phase=function(value){original.call(this,value);if((phase==="publishing"&&value==="publishing"&&++count===2)||(phase==="cleanup"&&value==="committed")||(phase==="rollback"&&value==="restored"))crash();};',
        'const transaction=new RepositoryFileTransaction(root,async id=>!!db.query("SELECT id FROM receipts WHERE id=?").get(id));',
        'await transaction.run("crash",[...["a","b"].map(x=>({relative:"module/"+x,content:new TextEncoder().encode("new-"+x)})),{relative:"new/deep/a",content:new TextEncoder().encode("new")},{relative:"new/deep/b",content:new TextEncoder().encode("sibling")}],false,async()=>{if(phase==="before-commit")crash();if(phase==="rollback")throw Error("rollback");db.query("INSERT INTO receipts VALUES(?)").run("crash");if(phase==="committed")crash();});',
        'throw Error("Missed crash point");',
      ].join("\n")
    );
    const child = spawn("bun", [script], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (value) => {
      output += value;
    });
    child.stderr.on("data", (value) => {
      output += value;
    });
    const exit = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    expect(await read("crash-point"), output).toBe(phase);
    expect(exit, output).not.toBe(0);
    // The dead owner's stale lock is aged to simulate elapsed restart time without a 30s test sleep.
    const lockPath = path.join(root, REPOSITORY_RESTORE_ROOT + ".lock");
    const old = new Date(Date.now() - 60000);
    await fs.utimes(lockPath, old, old);
    transaction = new RepositoryFileTransaction(
      root,
      async (id) => !!db.prepare("SELECT id FROM receipts WHERE id=?").get(id)
    );
    await transaction.initialize();
    const committed = ["committed", "cleanup"].includes(phase);
    expect(await read("module/a")).toBe(committed ? "new-a" : "old-a");
    expect(await read("module/b")).toBe(committed ? "new-b" : "old-b");
    expect((await fs.readdir(path.join(root, "module"))).sort()).toEqual([
      "a",
      "b",
    ]);
    if (committed) expect(await read("new/deep/b")).toBe("sibling");
    else
      await expect(fs.stat(path.join(root, "new"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    await transaction.close();
    transaction = new RepositoryFileTransaction(
      root,
      async (id) => !!db.prepare("SELECT id FROM receipts WHERE id=?").get(id)
    );
    await transaction.initialize();
    expect(await read("module/a")).toBe(committed ? "new-a" : "old-a");
  },
  20000
);

it("compensates earlier files when a later publication fails before database commit", async () => {
  await seed("module/a", "old-a");
  await seed("module/b", "old-b");
  const rename = fs.rename.bind(fs),
    commitAction = vi.fn();
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (
      String(from) === path.join(root, "module/b") &&
      String(to).endsWith("previous")
    )
      throw Object.assign(Error("volume full"), { code: "ENOSPC" });
    return rename(from, to);
  });
  await expect(
    transaction.run(
      "full",
      [file("module/a", "new-a"), file("module/b", "new-b")],
      false,
      commitAction
    )
  ).rejects.toMatchObject({ code: "ENOSPC" });
  expect(commitAction).not.toHaveBeenCalled();
  expect(await read("module/a")).toBe("old-a");
  expect(await read("module/b")).toBe("old-b");
});
it("preserves all before-images when the commit witness is temporarily unreadable and blocks reuse", async () => {
  await transaction.close();
  let unavailable = false;
  transaction = new RepositoryFileTransaction(root, async (id) => {
    if (unavailable) throw Error("witness unavailable");
    return !!db.prepare("SELECT id FROM receipts WHERE id=?").get(id);
  });
  await seed("module/a", "old");
  await expect(
    transaction.run("unknown", [file("module/a", "new")], false, async () => {
      commit("unknown");
      unavailable = true;
    })
  ).rejects.toThrow("witness unavailable");
  expect(await read("module/a")).toBe("new");
  const backup = (await fs.readdir(path.join(root, "module"))).find((name) =>
    name.endsWith(".previous")
  )!;
  expect(await read("module/" + backup + "/previous")).toBe("old");
  await expect(
    transaction.run(
      "next",
      [file("module/b", "other")],
      false,
      async () => null
    )
  ).rejects.toThrow("witness unavailable");
  unavailable = false;
  await expect(transaction.retryRecovery()).resolves.toEqual([]);
  expect(await read("module/a")).toBe("new");
  await expect(
    fs.stat(path.join(root, "module", backup))
  ).rejects.toMatchObject({ code: "ENOENT" });
});

// Public recovery behavior: retries retain external edits and resume the durable physical checkpoint.
it("retries a blocked rollback after the changed target is moved aside, preserving the external copy", async () => {
  await seed("module/a", "old-a");
  await seed("module/b", "old-b");
  await expect(
    transaction.run(
      "blocked",
      [file("module/a", "new-a"), file("module/b", "new-b")],
      false,
      async () => {
        await seed("module/b", "external edit");
        throw Error("commit failed");
      }
    )
  ).rejects.toMatchObject({ code: "REPOSITORY_FILE_RECOVERY_REQUIRED" });
  expect(await read("module/a")).toBe("old-a");
  expect(await read("module/b")).toBe("external edit");
  const issues = await transaction.inspectRecovery();
  expect(issues).toHaveLength(1);
  expect(issues[0]).toMatchObject({
    targetPath: path.join(root, "module/b"),
    retryable: true,
  });
  expect(
    await read(path.relative(root, path.join(issues[0].backupPath, "previous")))
  ).toBe("old-b");
  await expect(transaction.retryRecovery()).resolves.toHaveLength(1);
  expect(await read("module/b")).toBe("external edit");
  await fs.rename(
    path.join(root, "module/b"),
    path.join(root, "external-copy")
  );
  await expect(transaction.retryRecovery()).resolves.toEqual([]);
  expect(await read("external-copy")).toBe("external edit");
  expect(await read("module/b")).toBe("old-b");
  await expect(
    transaction.run("next", [file("module/a", "next")], false, async () =>
      commit("next")
    )
  ).resolves.toMatchObject({ fileCount: 1 });
});
it("resumes a completed rollback checkpoint when an unregistered staging file blocked cleanup", async () => {
  await seed("module/a", "old");
  let stage!: string;
  await expect(
    transaction.run("staging", [file("module/a", "new")], false, async () => {
      // The source stage is removed by publication. Recreate an unregistered path before rollback.
      const journal = new DatabaseSync(
        path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite")
      );
      try {
        stage = JSON.parse(
          String(
            journal.prepare("SELECT record FROM replacements LIMIT 1").get()!
              .record
          )
        ).stage;
      } finally {
        journal.close();
      }
      await fs.writeFile(stage, "unregistered staging data");
      throw Error("commit failed");
    })
  ).rejects.toMatchObject({ code: "REPOSITORY_FILE_RECOVERY_REQUIRED" });
  expect(await read("module/a")).toBe("old");
  await fs.rename(stage, path.join(root, "retained-stage"));
  await expect(transaction.retryRecovery()).resolves.toEqual([]);
  expect(await read("module/a")).toBe("old");
  expect(await read("retained-stage")).toBe("unregistered staging data");
});
it("keeps a committed target and before-image when external changes block cleanup", async () => {
  await seed("module/a", "old");
  await expect(
    transaction.run(
      "committed-edit",
      [file("module/a", "new")],
      false,
      async () => {
        commit("committed-edit");
        await seed("module/a", "external committed edit");
      }
    )
  ).rejects.toMatchObject({ code: "REPOSITORY_FILE_RECOVERY_REQUIRED" });
  await expect(transaction.retryRecovery()).resolves.toHaveLength(1);
  const [issue] = await transaction.inspectRecovery();
  expect(await read("module/a")).toBe("external committed edit");
  expect(
    await fs.readFile(path.join(issue.backupPath, "previous"), "utf8")
  ).toBe("old");
  const review = await transaction.readRecovery();
  await transaction.preserveRecovery(review.reviewToken!);
  await transaction.initialize();
  expect(await read("module/a")).toBe("external committed edit");
  expect(
    await fs.readFile(path.join(issue.backupPath, "previous"), "utf8")
  ).toBe("old");
});

it("leaves another live owner's settled recovery untouched until that owner completes", async () => {
  const owner = new RepositoryFileTransaction(root, async () => false);
  await seed("module/a", "old");
  try {
    await expect(
      owner.run("live-recovery", [file("module/a", "new")], false, async () => {
        await seed("module/a", "external edit");
        throw Error("commit failed");
      })
    ).rejects.toMatchObject({ code: "REPOSITORY_FILE_RECOVERY_REQUIRED" });
    await expect(transaction.initialize()).rejects.toMatchObject({
      code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
    });
    expect(await transaction.inspectRecovery()).toMatchObject([
      { retryable: false },
    ]);
    expect(await transaction.retryRecovery()).toMatchObject([
      { retryable: false },
    ]);
    expect((await transaction.readRecovery()).reviewToken).toBeUndefined();
    await expect(
      transaction.preserveRecovery("a".repeat(64))
    ).rejects.toMatchObject({ code: "REPOSITORY_RECOVERY_REVIEW_CHANGED" });
    await fs.rename(
      path.join(root, "module/a"),
      path.join(root, "external-copy")
    );
    await expect(owner.retryRecovery()).resolves.toEqual([]);
    expect(await read("module/a")).toBe("old");
    expect(await read("external-copy")).toBe("external edit");
  } finally {
    await owner.close();
  }
});

it("keeps a later failed restore frozen when an earlier preservation request is replayed", async () => {
  await seed("module/a", "old");
  const fail = async (id: string) => {
    await expect(
      transaction.run(id, [file("module/a", "new")], false, async () => {
        await seed("module/a", "external-" + id);
        throw Error("commit failed");
      })
    ).rejects.toMatchObject({ code: "REPOSITORY_FILE_RECOVERY_REQUIRED" });
  };
  await fail("first");
  const review = await transaction.readRecovery();
  await transaction.preserveRecovery(review.reviewToken!);
  await expect(
    transaction.run("first", [file("module/a", "replayed")], false, async () =>
      commit("first")
    )
  ).rejects.toMatchObject({ code: "REPOSITORY_RECOVERY_MANUALLY_RESOLVED" });
  await fail("second");
  expect(
    await transaction.preserveRecovery(review.reviewToken!, false)
  ).toHaveLength(1);
  expect(() => transaction.assertAvailable()).toThrow();
  expect(await transaction.readRecovery()).toMatchObject({
    issues: [{ targetPath: path.join(root, "module/a") }],
    retainedCount: 1,
  });
  expect(await read("module/a")).toBe("external-second");
});

it("restores a selected module through its mounted data directory and confines imported filenames", async () => {
  const volume = path.join(root, "module-volume"),
    outside = path.join(root, "external-volume");
  await Promise.all([fs.mkdir(volume), fs.mkdir(outside)]);
  await fs.symlink(
    volume,
    path.join(root, "module"),
    process.platform === "win32" ? "junction" : "dir"
  );
  await fs.writeFile(path.join(volume, "settings.json"), "old");
  await transaction.run(
    "mounted-restore",
    [file("module/settings.json", "new")],
    false,
    async () => {
      db.prepare("INSERT INTO receipts VALUES(?)").run("mounted-restore");
    }
  );
  expect(await fs.readFile(path.join(volume, "settings.json"), "utf8")).toBe(
    "new"
  );
  await fs.symlink(
    outside,
    path.join(volume, "escape"),
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(
    transaction.run(
      "escaped-restore",
      [file("module/escape/private.json", "blocked")],
      false,
      async () => {}
    )
  ).rejects.toThrow("超出所属数据目录");
});
