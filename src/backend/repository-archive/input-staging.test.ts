// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { RepositoryImportStaging } from "./input-staging";
import { BackendServices } from "../services";
import {
  REPOSITORY_INPUT_ROOT,
  type RepositoryInputLease,
  type RepositoryRecoveryStatus,
} from "../../shared/runtime/repository-archive";
let root: string,
  staging: RepositoryImportStaging,
  backend: BackendServices | undefined;
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-input-staging-"))
  );
  staging = new RepositoryImportStaging(root);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await backend?.shutdown();
  backend = undefined;
  await staging.close();
  await fs.rm(root, { recursive: true, force: true });
});
const absolute = (lease: RepositoryInputLease) =>
  path.join(root, ...lease.directory.split("/"));
async function prepared(seal = true) {
  const lease = await staging.begin(crypto.randomUUID(), process.pid);
  await fs.writeFile(path.join(absolute(lease), "0.bin"), "accepted input");
  await fs.writeFile(
    path.join(absolute(lease), "files.json"),
    JSON.stringify([
      { relative: "module/config.json", staged: lease.directory + "/0.bin" },
    ])
  );
  if (seal) await staging.seal(lease);
  return lease;
}
function ledger<T>(action: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(
    path.join(root, REPOSITORY_INPUT_ROOT, "journal.sqlite")
  );
  try {
    return action(db);
  } finally {
    db.close();
  }
}
// Reservation, immutable input acceptance and terminal receipts protect public import ownership across host/worker lifetime changes.
it("reserves one private directory, verifies inputs and replays completion without touching later recreations or legacy transfers", async () => {
  const legacy = path.join(root, "backend/repository-transfer/legacy.bin");
  await fs.mkdir(path.dirname(legacy), { recursive: true });
  await fs.writeFile(legacy, "legacy user bytes");
  const lease = await prepared();
  await expect(staging.seal(lease)).resolves.toBeNull();
  await staging.verify({
    operationId: lease.operationId,
    files: lease.directory + "/files.json",
    merge: false,
  });
  await expect(
    staging.release({ ...lease, owner: crypto.randomUUID() })
  ).rejects.toThrow("凭据");
  await staging.release(lease);
  await expect(fs.stat(absolute(lease))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await fs.mkdir(absolute(lease));
  await fs.writeFile(path.join(absolute(lease), "later"), "later bytes");
  await staging.release(lease);
  await staging.sweep();
  expect(await fs.readFile(path.join(absolute(lease), "later"), "utf8")).toBe(
    "later bytes"
  );
  expect(await fs.readFile(legacy, "utf8")).toBe("legacy user bytes");
  expect(await staging.status()).toEqual([]);
  await expect(staging.begin(lease.operationId, process.pid)).rejects.toThrow(
    "已经受理"
  );
});
it("rejects mismatched groups, slots, changed accepted bytes and linked source paths", async () => {
  const lease = await prepared(),
    other = await prepared();
  await expect(
    staging.verify({
      operationId: lease.operationId,
      files: other.directory + "/files.json",
      merge: false,
    })
  ).rejects.toThrow("不一致");
  await expect(
    staging.verify({
      operationId: lease.operationId,
      sessions: lease.directory + "/tools.sqlite",
      files: lease.directory + "/files.json",
      merge: false,
    })
  ).rejects.toThrow("不一致");
  await fs.writeFile(path.join(absolute(lease), "0.bin"), "edited input");
  await expect(
    staging.verify({
      operationId: lease.operationId,
      files: lease.directory + "/files.json",
      merge: false,
    })
  ).rejects.toThrow("已有变化");
  await expect(staging.release(lease)).rejects.toThrow("修改内容");
  expect(await fs.readFile(path.join(absolute(lease), "0.bin"), "utf8")).toBe(
    "edited input"
  );
  await fs.rename(absolute(other), absolute(other) + "-original");
  await fs.symlink(
    absolute(lease),
    absolute(other),
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(staging.release(other)).rejects.toThrow();
  await fs.unlink(absolute(other));
});
it("preserves unsealed and unknown content while reporting the interrupted producer", async () => {
  const lease = await prepared(false);
  await fs.writeFile(
    path.join(absolute(lease), "unknown"),
    "unregistered bytes"
  );
  await expect(staging.seal(lease)).rejects.toThrow("未知内容");
  await staging.release(lease);
  expect((await staging.status())[0]).toMatchObject({
    operationId: lease.operationId,
    phase: "interrupted",
    problem: expect.any(String),
  });
  await staging.sweep();
  expect(await fs.readFile(path.join(absolute(lease), "unknown"), "utf8")).toBe(
    "unregistered bytes"
  );
  await expect(staging.seal(lease)).rejects.toThrow("已结束");
});
it("resumes partially consumed sealed inputs and protects added files until moved aside", async () => {
  const lease = await prepared();
  const unlink = fs.unlink.bind(fs);
  let interrupted = false,
    consumed = 0;
  vi.spyOn(fs, "unlink").mockImplementation(async (filename) => {
    if (
      !interrupted &&
      consumed === 1 &&
      String(filename).startsWith(absolute(lease) + path.sep)
    ) {
      interrupted = true;
      throw Error("unlink interrupted");
    }
    const result = await unlink(filename);
    if (String(filename).startsWith(absolute(lease) + path.sep)) consumed++;
    return result;
  });
  await expect(staging.release(lease)).rejects.toThrow("unlink interrupted");
  vi.restoreAllMocks();
  expect(consumed).toBe(1);
  expect(await fs.readdir(absolute(lease))).toHaveLength(1);
  await fs.writeFile(path.join(absolute(lease), "later"), "later user file");
  await expect(staging.release(lease)).rejects.toThrow("新增");
  await fs.rename(
    path.join(absolute(lease), "later"),
    path.join(root, "saved-later")
  );
  await staging.release(lease);
  expect(await fs.readFile(path.join(root, "saved-later"), "utf8")).toBe(
    "later user file"
  );
});
it("retries an interrupted completion receipt and protects a recreated directory before that receipt is saved", async () => {
  const lease = await prepared();
  ledger((db) =>
    db.exec(
      "CREATE TRIGGER refuse_completion BEFORE UPDATE ON inputs WHEN json_extract(NEW.record,'$.phase')='complete' BEGIN SELECT RAISE(ABORT,'completion receipt interrupted'); END;"
    )
  );
  await expect(staging.release(lease)).rejects.toThrow(
    "completion receipt interrupted"
  );
  await fs.mkdir(absolute(lease));
  await fs.writeFile(
    path.join(absolute(lease), "0.bin"),
    "later same-name file"
  );
  ledger((db) => db.exec("DROP TRIGGER refuse_completion"));
  await expect(staging.release(lease)).rejects.toThrow("被替换");
  expect(await fs.readFile(path.join(absolute(lease), "0.bin"), "utf8")).toBe(
    "later same-name file"
  );
});
it("waits for an in-flight public import before releasing its source files", async () => {
  backend = new BackendServices({ root });
  await backend.initialize();
  const lease = (await backend.call("repositories.beginInput", {
    operationId: crypto.randomUUID(),
    pid: process.pid,
  })) as RepositoryInputLease;
  await fs.writeFile(path.join(absolute(lease), "0.bin"), "accepted input");
  await fs.writeFile(
    path.join(absolute(lease), "files.json"),
    JSON.stringify([
      { relative: "module/config.json", staged: lease.directory + "/0.bin" },
    ])
  );
  await backend.call("repositories.sealInput", lease);
  let arrive!: () => void, release!: () => void;
  const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    }),
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  const open = fs.open.bind(fs);
  let held = false;
  vi.spyOn(fs, "open").mockImplementation((async (
    filename: string,
    flags: string,
    mode?: number
  ) => {
    if (
      !held &&
      filename === path.join(absolute(lease), "0.bin") &&
      flags === "r"
    ) {
      held = true;
      arrive();
      await gate;
    }
    return open(filename, flags, mode);
  }) as typeof fs.open);
  const importing = backend.call("repositories.importFiles", {
    operationId: lease.operationId,
    files: lease.directory + "/files.json",
    merge: false,
  });
  await arrived;
  let released = false;
  const releasing = backend
    .call("repositories.releaseInput", lease)
    .then(() => {
      released = true;
    });
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(released).toBe(false);
    expect(await fs.readFile(path.join(absolute(lease), "0.bin"), "utf8")).toBe(
      "accepted input"
    );
  } finally {
    release();
  }
  await importing;
  await releasing;
  expect(await fs.readFile(path.join(root, "module/config.json"), "utf8")).toBe(
    "accepted input"
  );
  expect(
    (
      (await backend.call(
        "repositories.readRecovery",
        null
      )) as RepositoryRecoveryStatus
    ).directories.filter((entry) => entry.kind === "input").length
  ).toBe(0);
});
async function crash(sealed: boolean) {
  const script = path.join(root, "crash-input.mjs");
  await fs.writeFile(
    script,
    `
    import fs from 'node:fs/promises';
    import {RepositoryImportStaging} from ${JSON.stringify(fileURLToPath(new URL("./input-staging.ts", import.meta.url)))};
    const inputs = new RepositoryImportStaging(${JSON.stringify(root)});
    const lease = await inputs.begin(crypto.randomUUID(), process.pid);
    await fs.writeFile(${JSON.stringify(root)}+'/'+lease.directory+'/files.json','[]');
    await fs.writeFile(${JSON.stringify(root)}+'/'+lease.directory+'/0.bin','crash bytes');
    if (${sealed}) await inputs.seal(lease);
    console.log('AIO_INPUT_READY '+JSON.stringify(lease));
    setInterval(()=>{},1000);
  `
  );
  const child = spawn("bun", [script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "",
    errors = "";
  child.stderr.on("data", (data) => {
    errors += data;
  });
  const ready = new Promise<RepositoryInputLease>((resolve, reject) => {
    child.once("error", reject);
    child.stdout.on("data", (data) => {
      output += data;
      const match = /AIO_INPUT_READY (.+)\r?\n/.exec(output);
      if (match) resolve(JSON.parse(match[1]));
    });
    child.once("exit", (code) => reject(Error("child exit " + code + errors)));
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  let lease: RepositoryInputLease;
  try {
    lease = await ready;
  } finally {
    child.kill("SIGKILL");
    await closed;
  }
  return lease;
}
it("reclaims sealed inputs after actual producer/backend death while retaining unsealed crash bytes", async () => {
  const sealed = await crash(true),
    writing = await crash(false);
  await staging.initialize();
  await expect(fs.stat(absolute(sealed))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await fs.readFile(path.join(absolute(writing), "0.bin"), "utf8")).toBe(
    "crash bytes"
  );
  expect(await staging.status()).toMatchObject([
    { operationId: writing.operationId, phase: "interrupted" },
  ]);
  await staging.release(sealed);
});
it("keeps live producers and occupied reservations intact across another backend owner", async () => {
  const lease = await prepared();
  await staging.initialize();
  const next = new RepositoryImportStaging(root);
  try {
    await next.initialize();
    expect(await fs.readFile(path.join(absolute(lease), "0.bin"), "utf8")).toBe(
      "accepted input"
    );
  } finally {
    await next.close();
  }
  const operationId = crypto.randomUUID(),
    collision = path.join(root, REPOSITORY_INPUT_ROOT, operationId);
  await fs.mkdir(collision);
  await fs.writeFile(path.join(collision, "keep"), "occupied bytes");
  await expect(staging.begin(operationId, process.pid)).rejects.toThrow(
    "已有内容"
  );
  expect(await fs.readFile(path.join(collision, "keep"), "utf8")).toBe(
    "occupied bytes"
  );
});
it("keeps input release reachable after file recovery freezes startup while refusing new producer reservations", async () => {
  const lease = await prepared();
  const { RepositoryFileTransaction } = await import("./files");
  const target = path.join(root, "module/config.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, "old config");
  const files = new RepositoryFileTransaction(root, async () => false);
  try {
    await expect(
      files.run(
        "failed-startup",
        [
          {
            relative: "module/config.json",
            content: Buffer.from("new config"),
          },
        ],
        false,
        async () => {
          await fs.writeFile(target, "external edit");
          throw Error("commit interrupted");
        }
      )
    ).rejects.toMatchObject({ code: "REPOSITORY_FILE_RECOVERY_REQUIRED" });
  } finally {
    await files.close();
  }
  backend = new BackendServices({ root });
  await expect(backend.initialize()).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  await expect(
    backend.call("repositories.beginInput", {
      operationId: crypto.randomUUID(),
      pid: process.pid,
    })
  ).rejects.toMatchObject({ code: "REPOSITORY_FILE_RECOVERY_REQUIRED" });
  await expect(
    backend.call("repositories.releaseInput", lease)
  ).resolves.toBeNull();
  await expect(fs.stat(absolute(lease))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await fs.readFile(target, "utf8")).toBe("external edit");
  expect(
    (
      (await backend.call(
        "repositories.readRecovery",
        null
      )) as RepositoryRecoveryStatus
    ).issues.length
  ).toBe(1);
});
it("ignores a saved backend PID and strips it on the next input write", async () => {
  const lease = await prepared();
  ledger((db) => {
    const row = db
      .prepare("SELECT record FROM inputs WHERE operation_id=?")
      .get(lease.operationId)!;
    db.prepare("UPDATE inputs SET record=? WHERE operation_id=?").run(
      JSON.stringify({
        ...JSON.parse(String(row.record)),
        backendPid: process.pid,
      }),
      lease.operationId
    );
  });
  await staging.verify({
    operationId: lease.operationId,
    files: lease.directory + "/files.json",
    merge: false,
  });
  expect(
    ledger((db) =>
      JSON.parse(
        String(
          db
            .prepare("SELECT record FROM inputs WHERE operation_id=?")
            .get(lease.operationId)!.record
        )
      )
    ).backendPid
  ).toBeUndefined();
  await staging.release(lease);
});

it("holds active backend consumers after native producer exit and drains failed duplicate reservations independently", async () => {
  const lease = await crash(true);
  const command = {
    operationId: lease.operationId,
    files: lease.directory + "/files.json",
    merge: false,
  };
  let release!: () => void, entered!: () => void;
  const hold = new Promise<void>((done) => {
      release = done;
    }),
    ready = new Promise<void>((done) => {
      entered = done;
    });
  const running = staging.use(command, async () => {
    await staging.verify(command);
    entered();
    await hold;
  });
  await ready;
  try {
    await expect(
      staging.use(command, async () => {
        throw Error("duplicate rejected");
      })
    ).rejects.toThrow("duplicate rejected");
    await staging.cleanup();
    expect(await fs.readFile(path.join(absolute(lease), "0.bin"), "utf8")).toBe(
      "crash bytes"
    );
    expect(await staging.status()).toMatchObject([
      { operationId: lease.operationId, active: true },
    ]);
  } finally {
    release();
    await running;
  }
  await staging.cleanup();
  await expect(fs.stat(absolute(lease))).rejects.toMatchObject({
    code: "ENOENT",
  });
});
