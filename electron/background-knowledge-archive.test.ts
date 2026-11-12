// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { Knowledge } from "./knowledge";
import { BackgroundRuntime } from "./background-runtime";
import { createBackgroundHostServices } from "./background-host-services";
import { spawnBackgroundBun } from "./background-bun-process";
import type { UtilityWorker } from "./utility-worker";
import type { RepositorySnapshot } from "../src/shared/runtime/repository-archive";
let directory: string,
  root: string,
  owner: Knowledge,
  runtime: BackgroundRuntime,
  worker: UtilityWorker;
const nativeRoot = path.resolve(
  ".tmp/knowledge-archive-tests",
  String(process.pid)
);
let exitCount = 0;
let validating: (() => void) | undefined,
  validationGate: Promise<void> | undefined;
beforeAll(async () => {
  directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "aio-native-knowledge-archive-")
  );
  const exec = promisify(execFile);
  const { stdout } = await exec("bun", ["--print", "process.execPath"], {
    windowsHide: true,
  });
  const binary = path.join(
    directory,
    process.platform === "win32" ? "bun.exe" : "bun"
  );
  await fs.copyFile(stdout.trim(), binary);
  if (process.platform !== "win32") await fs.chmod(binary, 0o755);
  await exec(
    "bun",
    [
      "build",
      "src/background-runtime/worker.ts",
      "--target=bun",
      "--format=cjs",
      "--outfile",
      path.join(directory, "worker.cjs"),
    ],
    { windowsHide: true, timeout: 30000 }
  );
  // Node retains loaded addon DLLs until its process exits. Keep compiled dependencies outside disposable data fixtures.
  await fs.mkdir(path.join(nativeRoot, "native-runtime"), { recursive: true });
  const library =
    process.platform === "win32"
      ? "aiohub_knowledge_addon.dll"
      : process.platform === "darwin"
        ? "libaiohub_knowledge_addon.dylib"
        : "libaiohub_knowledge_addon.so";
  await fs.copyFile(
    path.resolve("native/knowledge-addon/target/release", library),
    path.join(nativeRoot, "native-runtime/knowledge-addon.node")
  );
}, 30000);
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(directory, "data-"));
  validating = undefined;
  validationGate = undefined;
  exitCount = 0;
  owner = new Knowledge(root, nativeRoot);
  const services = createBackgroundHostServices({
    environment: {
      root,
      runtimeRoot: nativeRoot,
      knowledgeArchiveEnabled: true,
    },
    knowledge: owner,
    configuration: {
      load: async () => {
        throw Error("Unexpected credential read");
      },
    },
    keys: {
      run: async () => {
        throw Error("Unexpected key call");
      },
    },
  });
  runtime = new BackgroundRuntime({
    services: async (request) => {
      const result = await services(request);
      if (
        request.method === "context.knowledge.archive" &&
        request.params.action === "validate" &&
        validationGate
      ) {
        validating?.();
        await validationGate;
      }
      return result;
    },
    spawnWorker: () => {
      worker = spawnBackgroundBun(directory);
      worker.on("exit", () => exitCount++);
      return worker;
    },
    onKnowledgeOwnerClosed: () => owner.resetArchiveOwner(),
    shutdownTimeoutMs: 10000,
  });
});
afterEach(async () => {
  await runtime.shutdown();
  await owner.shutdown();
});
afterAll(async () => {
  await fs.rm(directory, { recursive: true, force: true });
});
const call = (method: string, payload: unknown = null) =>
  runtime.call(1, method, payload);
const deadWorkerLocks = async () => {
  // The exit event proves this fixture owner is gone; advance its leases instead of waiting 30 seconds.
  expect(exitCount).toBe(1);
  const old = new Date(Date.now() - 60000);
  for (const relative of await fs.readdir(root, { recursive: true }))
    if (relative.endsWith(".lock"))
      await fs.utimes(path.join(root, relative), old, old).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
};
const exportFiles = async () => {
  const snapshot = (await call("repositories.export", {
    id: crypto.randomUUID(),
  })) as RepositorySnapshot;
  try {
    const files: Record<string, Buffer> = {};
    for (const name of await fs.readdir(path.join(root, "knowledge/libraries")))
      if (name.endsWith(".kdb"))
        files["knowledge/libraries/" + name] = await fs.readFile(
          path.join(root, "knowledge/libraries", name)
        );
    files["knowledge/knowledge_meta.db"] = await fs.readFile(
      path.join(root, "knowledge/knowledge_meta.db")
    );
    return files;
  } finally {
    await call("repositories.release", {
      id: snapshot.id,
      lease: snapshot.lease,
    });
  }
};
const stage = async (
  files: Record<string, Buffer | string>,
  operationId = crypto.randomUUID()
) => {
  const prefix = "backend/repository-transfer/" + crypto.randomUUID();
  await fs.mkdir(path.join(root, "backend/repository-transfer"), {
    recursive: true,
  });
  const manifest = [];
  for (const [relative, body] of Object.entries(files)) {
    const staged = prefix + "-" + manifest.length + ".bin";
    await fs.writeFile(path.join(root, staged), body);
    manifest.push({ relative, staged });
  }
  await fs.writeFile(
    path.join(root, prefix + "-files.json"),
    JSON.stringify(manifest)
  );
  return { operationId, files: prefix + "-files.json", merge: false };
};
it("holds native entry points through a production Worker snapshot and releases a dead capture owner", async () => {
  await owner.run("knowledge_create_library", { name: "Captured" });
  await call("repositories.export", { id: crypto.randomUUID() });
  await expect(
    owner.run("knowledge_create_library", { name: "Blocked" })
  ).rejects.toThrow();
  worker.kill();
  await vi.waitFor(() => expect(exitCount).toBe(1));
  await deadWorkerLocks();
  await call("tools.listTasks");
  expect(await owner.run("knowledge_list_libraries", {})).toMatchObject([
    { name: "Captured" },
  ]);
}, 30000);
it("restores native files, compensates damaged groups, repairs corrupt originals and permits the next native edit", async () => {
  const library = (await owner.run("knowledge_create_library", {
    name: "Captured",
  })) as { id: string };
  const original = await exportFiles();
  await owner.run("knowledge_update_library", {
    libraryId: library.id,
    name: "Changed",
  });
  await call("repositories.importFiles", await stage(original));
  expect(await owner.run("knowledge_list_libraries", {})).toMatchObject([
    { name: "Captured" },
  ]);
  await fs.mkdir(path.join(root, "module"));
  await fs.writeFile(path.join(root, "module/config.json"), "original");
  const invalid = await stage({
    ["knowledge/libraries/" + library.id + ".kdb"]: "damaged SQLite",
    "module/config.json": "invalid-group",
  });
  await expect(call("repositories.importFiles", invalid)).rejects.toMatchObject(
    { code: "REPOSITORY_KNOWLEDGE_INVALID" }
  );
  expect(await fs.readFile(path.join(root, "module/config.json"), "utf8")).toBe(
    "original"
  );
  expect(await owner.run("knowledge_list_libraries", {})).toMatchObject([
    { name: "Captured" },
  ]);
  await fs.writeFile(
    path.join(root, "knowledge/knowledge_meta.db"),
    "damaged source"
  );
  await call("repositories.importFiles", await stage(original));
  await owner.run("knowledge_update_library", {
    libraryId: library.id,
    name: "After repair",
  });
  expect(await owner.run("knowledge_list_libraries", {})).toMatchObject([
    { name: "After repair" },
  ]);
}, 30000);

it("keeps interrupted native publication frozen until the replacement Worker compensates its file group", async () => {
  const library = (await owner.run("knowledge_create_library", {
    name: "Captured",
  })) as { id: string };
  const original = await exportFiles();
  await owner.run("knowledge_update_library", {
    libraryId: library.id,
    name: "Local",
  });
  await fs.mkdir(path.join(root, "module"));
  await fs.writeFile(path.join(root, "module/config.json"), "local");
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((done) => {
    enter = done;
  });
  validationGate = new Promise<void>((done) => {
    release = done;
  });
  validating = enter;
  const importing = call(
    "repositories.importFiles",
    await stage({ ...original, "module/config.json": "incoming" })
  );
  const rejected = expect(importing).rejects.toThrow();
  try {
    await entered;
    expect(
      await fs.readFile(path.join(root, "module/config.json"), "utf8")
    ).toBe("incoming");
    worker.kill();
    await vi.waitFor(() => expect(exitCount).toBe(1));
    await rejected;
    await expect(owner.run("knowledge_list_libraries", {})).rejects.toThrow();
  } finally {
    release();
  }
  await deadWorkerLocks();
  await call("tools.listTasks");
  expect(await fs.readFile(path.join(root, "module/config.json"), "utf8")).toBe(
    "local"
  );
  expect(await owner.run("knowledge_list_libraries", {})).toMatchObject([
    { name: "Local" },
  ]);
}, 30000);
