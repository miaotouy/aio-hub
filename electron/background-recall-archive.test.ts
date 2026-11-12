// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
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
import { Recall } from "./recall";
import { BackgroundRuntime } from "./background-runtime";
import { createBackgroundHostServices } from "./background-host-services";
import { spawnBackgroundBun } from "./background-bun-process";
import type { UtilityWorker } from "./utility-worker";
import type { RepositorySnapshot } from "../src/shared/runtime/repository-archive";
let directory: string,
  root: string,
  owner: Recall,
  runtime: BackgroundRuntime,
  worker: UtilityWorker;
const nativeRoot = path.resolve(
  ".tmp/recall-archive-tests",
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
  owner = new Recall(root, nativeRoot);
  const services = createBackgroundHostServices({
    environment: {
      root,
      runtimeRoot: nativeRoot,
      recallArchiveEnabled: true,
    },
    recall: owner,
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
        request.method === "context.recall.archive" &&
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
    onRecallOwnerClosed: () => owner.resetArchiveOwner(),
    onBackupOwnerClosed: () => owner.resetBackupSessions(),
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
    for (const name of ["recall.db", "recall-vectors.db"])
      files["recall/" + name] = await fs.readFile(
        path.join(root, "recall", name)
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
const search = async (query: string, recallId: string) => {
  const compiled = (await owner.run("recall_compile_retrieval_pipeline", {
    presetId: "algorithmic",
    runId: "archive",
    limit: 6,
  })) as { configHash: string };
  return owner.run("recall_run_retrieval_pipeline", {
    request: {
      query,
      presetId: "algorithmic",
      runId: "archive",
      configHash: compiled.configHash,
      filters: { recallIds: [recallId] },
    },
  });
};
const seed = async () => {
  const meta = {
    id: crypto.randomUUID(),
    name: "Captured",
    vectorization: {
      isIndexed: false,
      modelUsed: "",
      dimension: 0,
      totalTokens: 0,
    },
  };
  await owner.run("recall_save_base_meta", { recallId: meta.id, meta });
  const entry = {
    id: crypto.randomUUID(),
    key: "fixture",
    content: "Captured content",
  };
  await owner.run("recall_upsert_entry", { recallId: meta.id, entry });
  return { meta, entry };
};
it("holds native entry points and prepared backup sessions through joint capture", async () => {
  const { meta } = await seed();
  const prepared = (await owner.run("_recall_backup_prepare_export", {
    recallId: meta.id,
  })) as { token: string };
  await expect(
    call("repositories.export", { id: crypto.randomUUID() })
  ).rejects.toMatchObject({ code: "REPOSITORY_RECALL_ACTIVE" });
  await owner.run("_recall_backup_discard_export", { token: prepared.token });
  const snapshot = (await call("repositories.export", {
    id: crypto.randomUUID(),
  })) as RepositorySnapshot;
  await expect(owner.initialize()).rejects.toThrow("归档");
  await expect(
    owner.run("recall_set_embedding_cache", {
      modelId: "test",
      text: "q",
      vector: [1],
    })
  ).rejects.toThrow("归档");
  await call("repositories.release", {
    id: snapshot.id,
    lease: snapshot.lease,
  });
  await call("repositories.export", { id: crypto.randomUUID() });
  worker.kill();
  await vi.waitFor(() => expect(exitCount).toBe(1));
  await deadWorkerLocks();
  await call("tools.listTasks");
  expect(await owner.run("recall_list_bases", {})).toMatchObject([
    { name: "Captured" },
  ]);
}, 30000);
it("restores both databases, replaces native caches and compensates damaged groups", async () => {
  const { meta, entry } = await seed();
  await owner.run("recall_update_entry_vector", {
    recallId: meta.id,
    entryId: entry.id,
    model: "model",
    vector: [1, 0],
    tokens: 7,
  });
  await owner.run("recall_sync_tag_vectors", {
    modelId: "model",
    data: [["captured", [1, 0]]],
  });
  const original = await exportFiles();
  await owner.run("recall_upsert_entry", {
    recallId: meta.id,
    entry: { ...entry, content: "Local content" },
  });
  await owner.run("recall_clear_tag_pool", { modelId: "model" });
  await owner.run("recall_sync_tag_vectors", {
    modelId: "model",
    data: [["stale", [0, 1]]],
  });
  await owner.run("recall_set_embedding_cache", {
    modelId: "model",
    text: "stale",
    vector: [0, 1],
    maxItems: 32,
  });
  expect(await search("Local", meta.id)).toMatchObject({
    outcome: "success",
    results: [{ entry: { content: "Local content" } }],
  });
  await call("repositories.importFiles", await stage(original));
  expect(await search("Captured", meta.id)).toMatchObject({
    outcome: "success",
    results: [{ entry: { content: "Captured content" } }],
  });
  expect(
    await owner.run("recall_load_entry", {
      recallId: meta.id,
      entryId: entry.id,
    })
  ).toMatchObject({ content: "Captured content" });
  expect(await owner.run("recall_list_all_tags", { modelId: "model" })).toEqual(
    ["captured"]
  );
  expect(
    await owner.run("recall_get_embedding_cache", {
      modelId: "model",
      text: "stale",
    })
  ).toBeNull();
  expect(
    await owner.run("recall_load_model_vectors", {
      recallId: meta.id,
      modelId: "model",
    })
  ).toMatchObject({ loadedCount: 1, dimension: 2 });
  await fs.mkdir(path.join(root, "module"));
  await fs.writeFile(path.join(root, "module/config.json"), "original");
  await expect(
    call(
      "repositories.importFiles",
      await stage({
        "recall/recall-vectors.db": "damaged",
        "module/config.json": "bad group",
      })
    )
  ).rejects.toMatchObject({ code: "REPOSITORY_RECALL_INVALID" });
  expect(await fs.readFile(path.join(root, "module/config.json"), "utf8")).toBe(
    "original"
  );
  const malformed = path.join(directory, crypto.randomUUID() + ".sqlite");
  await fs.writeFile(malformed, original["recall/recall-vectors.db"]);
  const db = new DatabaseSync(malformed);
  try {
    db.exec(
      "UPDATE recall_tag_vectors SET dimension=1, vector_blob=X'0000807F'"
    );
  } finally {
    db.close();
  }
  await expect(
    call(
      "repositories.importFiles",
      await stage({
        "recall/recall-vectors.db": await fs.readFile(malformed),
        "module/config.json": "bad vector group",
      })
    )
  ).rejects.toMatchObject({ code: "REPOSITORY_RECALL_INVALID" });
  expect(await fs.readFile(path.join(root, "module/config.json"), "utf8")).toBe(
    "original"
  );
  await fs.writeFile(path.join(root, "recall/recall.db"), "damaged source");
  await call("repositories.importFiles", await stage(original));
  await owner.run("recall_save_base_meta", {
    recallId: meta.id,
    meta: { ...meta, name: "After repair" },
  });
  expect(await owner.run("recall_list_bases", {})).toMatchObject([
    { name: "After repair" },
  ]);
}, 30000);
it.each(["worker", "host"] as const)(
  "keeps publication frozen across %s replacement until compensation and cache reload",
  async (kind) => {
    const { meta } = await seed();
    const original = await exportFiles();
    await owner.run("recall_save_base_meta", {
      recallId: meta.id,
      meta: { ...meta, name: "Local" },
    });
    await fs.mkdir(path.join(root, "module"));
    await fs.writeFile(path.join(root, "module/config.json"), "local");
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((done) => (enter = done));
    validationGate = new Promise<void>((done) => (release = done));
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
      await expect(owner.run("recall_list_bases", {})).rejects.toThrow("归档");
    } finally {
      release();
    }
    await deadWorkerLocks();
    if (kind === "host") {
      await runtime.shutdown();
      await owner.shutdown();
      owner = new Recall(root, nativeRoot);
      await expect(owner.initialize()).rejects.toThrow("归档");
      const services = createBackgroundHostServices({
        environment: {
          root,
          runtimeRoot: nativeRoot,
          recallArchiveEnabled: true,
        },
        recall: owner,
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
        services,
        spawnWorker: () => spawnBackgroundBun(directory),
        onRecallOwnerClosed: () => owner.resetArchiveOwner(),
        onBackupOwnerClosed: () => owner.resetBackupSessions(),
        shutdownTimeoutMs: 10000,
      });
    }
    await call("tools.listTasks");
    expect(
      await fs.readFile(path.join(root, "module/config.json"), "utf8")
    ).toBe("local");
    expect(await owner.run("recall_list_bases", {})).toMatchObject([
      { name: "Local" },
    ]);
  },
  30000
);
