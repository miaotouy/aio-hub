// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import JSZip from "jszip";
import { ConfigArchive } from "./config-archive";

let directory: string, root: string, service: ConfigArchive;
let importer: ConfigArchive | undefined;
const owners: { shutdown(): Promise<void> }[] = [];
function fileService(
  target: string,
  limits: ConstructorParameters<typeof ConfigArchive>[2] = {}
) {
  let owner:
    Promise<import("../src/backend/services").BackendServices> | undefined;
  return new ConfigArchive(target, "test", limits, {
    call: async (method, payload) => {
      owner ??= (async () => {
        const { BackendServices } = await import("../src/backend/services");
        const backend = new BackendServices({ root: target });
        owners.push(backend);
        await backend.initialize();
        return backend;
      })();
      return (await owner).call(method, payload) as any;
    },
  });
}
const run = <T = unknown>(name: string, args: Record<string, unknown> = {}) =>
  service.run(name, args) as Promise<T>;
const write = async (relative: string, value: string | Uint8Array) => {
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, value);
};
const archive = async (
  files: Record<string, string | Uint8Array>,
  options: { manifest?: unknown; platform?: "UNIX"; link?: boolean } = {}
) => {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files))
    zip.file(name, content, {
      createFolders: false,
      ...(options.link ? { unixPermissions: 0o120777 } : {}),
    });
  zip.file(
    "manifest.json",
    JSON.stringify(
      options.manifest ?? {
        timestamp: "2026-11-04T10:00:00+08:00",
        app_version: "0.7.1",
        file_count: Object.keys(files).length,
      }
    )
  );
  const filename = path.join(directory, crypto.randomUUID() + ".zip");
  await fs.writeFile(
    filename,
    await zip.generateAsync({ type: "nodebuffer", platform: options.platform })
  );
  return filename;
};
const importZip = (zipFilePath: string, merge = false) =>
  (importer ?? service).run("import_all_configs_from_zip", {
    zipFilePath,
    merge,
  }) as Promise<string>;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-config-test-"));
  root = path.join(directory, "app");
  await fs.mkdir(root);
  service = new ConfigArchive(root, "0.7.1-test");
  importer = fileService(root);
});
afterEach(async () => {
  for (const owner of owners.splice(0)) await owner.shutdown();
  await fs.rm(directory, { recursive: true, force: true });
});

describe("Electron configuration backups", () => {
  it("round-trips a Rust-compatible manifest, nested binary resources and root settings, excluding runtime state", async () => {
    await write(
      "app-settings/settings.json",
      JSON.stringify({ timezone: "Asia/Shanghai", theme: "dark" })
    );
    await write(
      "agent-manager/agents/one/assets/photo.png",
      new Uint8Array([0, 1, 255, 0])
    );
    await write("root.json", "{}");
    for (const name of [
      "logs/current.log",
      "control.json",
      "llm-runtime/call-logs.sqlite",
      "llm-runtime/call-logs.sqlite-wal",
      "llm-runtime/call-logs.sqlite-shm",
      "module/logs/trace.json",
      "module/trace.log",
      "Network/Cookies",
      "Cache/data",
      "runtime/plugin-chat/call-abcdef/input.json",
      "backend/tool-transfer/owned-snapshot.sqlite",
      "tmp/agent-asset-inputs/pending.bin",
      "backend/repository-archives/leases.json",
      "backend/file-replacements/journal.sqlite",
      "knowledge/knowledge_meta.db-wal",
      "recall/recall-vectors.db-wal",
      "recall/recall.db-shm/payload",
      "recall/backup-staging/session/file",
      "knowledge/libraries/fixture.kdb-shm/payload",
      "web-distillery/cookie-profiles.json.lock/payload",
      "backend/plugins/package-transactions/owned.json",
      "backend/plugins/settings-owner.lock/data",
      ".plugin-install/package-prepared/manifest.json",
      "backend/repository-archives/owned-snapshot/sessions.sqlite",
      "Local State",
      "declarative_performance_observer.db",
      "Extension State/data",
      "GPUPersistentCache/cache",
      "module/.DS_Store",
      "module/Thumbs.db",
    ])
      await write(name, "synthetic runtime fixture");
    const bytes = await run<Uint8Array>("export_all_configs_to_zip");
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    const manifest = JSON.parse(
      await zip.file("manifest.json")!.async("string")
    );
    expect(manifest).toMatchObject({
      app_version: "0.7.1-test",
      file_count: 3,
    });
    expect(manifest.timestamp).toMatch(/\+08:00$/);
    expect(Object.keys(zip.files).sort()).toEqual([
      "agent-manager/agents/one/assets/photo.png",
      "app-settings/settings.json",
      "manifest.json",
      "root.json",
    ]);
    expect(await run("list_config_files")).toEqual({
      "app-settings": ["settings.json"],
    });
    const filename = path.join(directory, "backup.zip");
    await fs.writeFile(filename, bytes);
    const restored = path.join(directory, "restored");
    await fs.mkdir(restored);
    const other = fileService(restored);
    expect(
      await other.run("import_all_configs_from_zip", {
        zipFilePath: filename,
        merge: false,
      })
    ).toContain("成功导入 3 个文件");
    expect(
      await fs.readFile(
        path.join(restored, "agent-manager/agents/one/assets/photo.png")
      )
    ).toEqual(Buffer.from([0, 1, 255, 0]));
    expect(
      JSON.parse(
        await fs.readFile(
          path.join(restored, "app-settings/settings.json"),
          "utf8"
        )
      )
    ).toEqual({ timezone: "Asia/Shanghai", theme: "dark" });
  }, 20000);
  it("restores older backups while preserving the current control connection and live call logs", async () => {
    const runtimeFiles = [
      "control.json",
      "llm-runtime/call-logs.sqlite",
      "llm-runtime/call-logs.sqlite-wal",
    ];
    for (const name of runtimeFiles) await write(name, "current owner");
    const incoming = await archive(
      Object.fromEntries([
        ["module/config.json", "restored"],
        ...runtimeFiles.map((name) => [name, "previous owner"]),
      ])
    );
    await importZip(incoming, false);
    expect(
      await fs.readFile(path.join(root, "module/config.json"), "utf8")
    ).toBe("restored");
    for (const name of runtimeFiles)
      expect(await fs.readFile(path.join(root, name), "utf8")).toBe(
        "current owner"
      );
  });
  it("deep-merges objects, appends unique array values and safely preserves JSON keys; overwrite keeps imported bytes", async () => {
    await write(
      "module/config.json",
      JSON.stringify({
        keep: 1,
        nested: { old: 1, value: "old" },
        list: [{ a: 1 }, "same"],
      })
    );
    const incoming =
      '{"nested":{"value":"new"},"list":[{"a":1},"same",2],"__proto__":{"polluted":true}}';
    const zip = await archive({ "module/config.json": incoming });
    expect(await importZip(zip, true)).toContain("其中 1 个已合并");
    const result = JSON.parse(
      await fs.readFile(path.join(root, "module/config.json"), "utf8")
    );
    expect(result).toMatchObject({
      keep: 1,
      nested: { old: 1, value: "new" },
      list: [{ a: 1 }, "same", 2],
    });
    expect(Object.hasOwn(result, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    await importZip(zip, false);
    expect(
      await fs.readFile(path.join(root, "module/config.json"), "utf8")
    ).toBe(incoming);
    await write("module/config.json", "broken JSON");
    await importZip(zip, true);
    expect(
      await fs.readFile(path.join(root, "module/config.json"), "utf8")
    ).toBe(incoming);
    const invalidUtf8 = Buffer.concat([
      Buffer.from('{"value":"'),
      Buffer.from([255]),
      Buffer.from('"}'),
    ]);
    await importZip(await archive({ "module/config.json": invalidUtf8 }), true);
    expect(await fs.readFile(path.join(root, "module/config.json"))).toEqual(
      invalidUtf8
    );
  });
  it("rejects hostile or ambiguous entry paths before changing any existing config", async () => {
    await write("module/config.json", "original");
    for (const name of [
      "../escape.txt",
      "module/../../escape.txt",
      "C:/escape.txt",
      "module\\escape.txt",
      "module/file:stream",
      "module/NUL.txt",
      "module/trailing. ",
      "Network/Cookies",
      "backend/tool-transfer/hostile.sqlite",
      "backend/repository-archives/leases.json",
      "backend/file-replacements/journal.sqlite",
      "knowledge/knowledge_meta.db-wal",
      "recall/recall-vectors.db-wal",
      "recall/recall.db-shm/payload",
      "recall/backup-staging/session/file",
      "knowledge/libraries/fixture.kdb-shm/payload",
      "web-distillery/cookie-profiles.json.lock/payload",
      "backend/plugins/package-transactions/owned.json",
      "backend/plugins/settings-owner.lock/data",
      ".plugin-install/package-prepared/manifest.json",
      "backend/tool-runtime.sqlite-wal",
    ]) {
      const zip = await archive({
        "module/config.json": "changed",
        [name]: "payload",
      });
      await expect(importZip(zip)).rejects.toThrow();
      expect(
        await fs.readFile(path.join(root, "module/config.json"), "utf8")
      ).toBe("original");
    }
    await expect(
      importZip(await archive({ "module/a.json": "1", "MODULE/A.json": "2" }))
    ).rejects.toThrow("重复");
    await expect(
      importZip(
        await archive(
          { "module/link": "target" },
          { platform: "UNIX", link: true }
        )
      )
    ).rejects.toThrow("链接");
    await expect(
      importZip(
        await archive({ module: "file", "module/config.json": "child" })
      )
    ).rejects.toThrow("冲突");
    expect(await fs.readdir(directory)).not.toContain("escape.txt");
  });
  it("validates manifest, corruption and decompression limits before applying files, then accepts a retry", async () => {
    await write("module/config.json", "original");
    await expect(
      importZip(
        await archive(
          { "module/config.json": "changed" },
          { manifest: { timestamp: "now", app_version: "old", file_count: 2 } }
        )
      )
    ).rejects.toThrow("清单");
    const hidden = await archive({
      "module/config.json": "changed",
      "hidden.bin": "x".repeat(1024),
    });
    const hiddenBytes = await fs.readFile(hidden);
    // A directory flag can hide nonempty contents from JSZip's public file collection.
    for (let offset = 0; offset + 46 < hiddenBytes.length; offset++) {
      if (hiddenBytes.readUInt32LE(offset) !== 0x02014b50) continue;
      const length = hiddenBytes.readUInt16LE(offset + 28);
      if (
        hiddenBytes.toString("utf8", offset + 46, offset + 46 + length) ===
        "hidden.bin"
      )
        hiddenBytes.writeUInt32LE(
          hiddenBytes.readUInt32LE(offset + 38) | 16,
          offset + 38
        );
    }
    await fs.writeFile(hidden, hiddenBytes);
    await expect(importZip(hidden)).rejects.toThrow("目录条目含文件数据");
    const corrupt = await archive({ "module/config.json": "CRC-sentinel" });
    const bytes = await fs.readFile(corrupt);
    bytes[bytes.indexOf("CRC-sentinel")] = 88;
    await fs.writeFile(corrupt, bytes);
    await expect(importZip(corrupt)).rejects.toThrow(/CRC32/);
    importer = fileService(root, { file: 256, expanded: 2048 });
    await expect(
      importZip(
        await archive({
          "module/config.json": "changed",
          "module/big.bin": "x".repeat(1024),
        })
      )
    ).rejects.toThrow("大小上限");
    expect(
      await fs.readFile(path.join(root, "module/config.json"), "utf8")
    ).toBe("original");
    await importZip(await archive({ "module/config.json": "recovered" }));
    expect(
      await fs.readFile(path.join(root, "module/config.json"), "utf8")
    ).toBe("recovered");
  });
  it("round-trips mounted data directories and rejects links escaping a mounted domain", async () => {
    const outside = path.join(directory, "outside");
    const escape = path.join(directory, "escape");
    await fs.mkdir(outside);
    await fs.mkdir(escape);
    await fs.writeFile(path.join(outside, "config.json"), "original");
    await fs.writeFile(path.join(escape, "config.json"), "protected");
    const linked = path.join(root, "linked");
    await fs.symlink(
      outside,
      linked,
      process.platform === "win32" ? "junction" : "dir"
    );
    const exported = await run<Uint8Array>("export_all_configs_to_zip");
    const zip = await JSZip.loadAsync(exported);
    expect(await zip.file("linked/config.json")!.async("string")).toBe(
      "original"
    );
    await fs.symlink(
      escape,
      path.join(outside, "escape"),
      process.platform === "win32" ? "junction" : "dir"
    );
    await expect(run("export_all_configs_to_zip")).rejects.toThrow(
      "超出所属数据目录"
    );
    await expect(
      importZip(await archive({ "linked/escape/config.json": "overwrite" }))
    ).rejects.toThrow("超出所属数据目录");
    await importZip(await archive({ "linked/config.json": "changed" }));
    expect(await fs.readFile(path.join(outside, "config.json"), "utf8")).toBe(
      "changed"
    );
    expect(await fs.readFile(path.join(escape, "config.json"), "utf8")).toBe(
      "protected"
    );
  });
});

it("backs up live domain repositories through Bun and restores before retained JSON sources", async () => {
  const { SessionRepository } = await import("../src/backend/chat/repository");
  const { RepositoryArchives } =
    await import("../src/backend/repository-archive/runtime");
  const { BackendToolRuntime } = await import("../src/backend/tools/runtime");
  const { BackendToolRegistry } = await import("../src/backend/tools/registry");
  const { NodeToolRuntimeStorage } =
    await import("../src/backend/tools/node-storage");
  const { until } = await import("../src/backend/tools/__tests__/fixture");
  const repository = new SessionRepository(root);
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  await registry.register({
    id: "fixture",
    name: "Fixture",
    methods: [
      {
        metadata: { name: "run", parameters: [], returnType: "string" },
        invoke: () => "saved in WAL",
      },
    ],
  });
  const tools = new BackendToolRuntime(
    registry,
    new NodeToolRuntimeStorage(root)
  );
  await tools.initialize();
  const { RepositorySnapshotLeases } =
    await import("../src/backend/repository-archive/leases");
  const archives = new RepositoryArchives(
    repository,
    tools,
    undefined,
    undefined,
    undefined,
    undefined,
    new RepositorySnapshotLeases(root)
  );
  const {
    RepositoryFileTransaction,
    repositoryFileCommitted,
    readRepositoryFiles,
  } = await import("../src/backend/repository-archive/files");
  const fileTransaction = new RepositoryFileTransaction(root, (id) =>
    repositoryFileCommitted(root, id)
  );
  await fileTransaction.initialize();
  archives.setFileRestore(async (command, commit) => {
    const result = await fileTransaction.run(
      command.operationId,
      await readRepositoryFiles(root, command.files!),
      command.merge,
      commit
    );
    return {
      ...result.value,
      fileCount: result.fileCount,
      mergedCount: result.mergedCount,
    };
  });
  const { WorldbooksRepository } =
    await import("../src/backend/worldbooks/repository");
  const books = new WorldbooksRepository(root);
  archives.registerDomains(books.repositoryDomain());
  await books.write({
    operationId: "create-book",
    changes: [
      {
        id: "book",
        expectedRevision: null,
        metadata: { name: "Accepted" },
        content: { entries: {} },
      },
    ],
  });

  const { RepositoryImportStaging } =
    await import("../src/backend/repository-archive/input-staging");
  const inputs = new RepositoryImportStaging(root);
  owners.push({ shutdown: () => inputs.close() });
  archives.setInputValidation((command) => inputs.verify(command));
  const transport = {
    call: (async (method: string, payload: any) => {
      if (method === "repositories.beginInput")
        return inputs.begin(payload.operationId, payload.pid);
      if (method === "repositories.sealInput") return inputs.seal(payload);
      if (method === "repositories.releaseInput")
        return inputs.release(payload);
      if (method === "repositories.export") return archives.export(payload.id);
      if (method === "repositories.release")
        return archives.release(payload.id, payload.lease);
      if (method === "repositories.import") return archives.import(payload);
      if (method === "repositories.finishImport")
        return archives.finishImport(payload.operationId);
      throw Error("Unexpected method " + method);
    }) as NonNullable<ConstructorParameters<typeof ConfigArchive>[3]>["call"],
  };
  service = new ConfigArchive(root, "test", {}, transport);
  importer = undefined;
  try {
    const document = {
      id: "backup-session",
      name: "Accepted",
      createdAt: "2026-11-07",
      updatedAt: "2026-11-07",
      messageCount: 0,
      rootNodeId: "root",
      activeLeafId: "root",
      history: [],
      historyIndex: -1,
      nodes: {
        root: {
          id: "root",
          parentId: null,
          childrenIds: [],
          role: "system" as const,
          status: "complete" as const,
          content: "Accepted body",
        },
      },
    };
    const receipt = await repository.save({
      operationId: "config-save",
      expectedRevision: null,
      session: document,
    });
    await write(
      `llm-chat/sessions/${document.id}.json`,
      JSON.stringify({ ...document, name: "Old source" })
    );
    const task = await tools.submit({
      operationId: "saved-tool",
      toolId: "fixture",
      method: "run",
      args: {},
    });
    await until(
      () => tools.read(task.id),
      (value) => value.snapshot.status === "completed"
    );
    await tools.cancelAndDrain(task.id);
    const bytes = await run<Uint8Array>("export_all_configs_to_zip");
    const zip = await JSZip.loadAsync(bytes);
    expect(
      Object.keys(zip.files)
        .filter((name) => /\.sqlite(?:-|$)/.test(name))
        .sort()
    ).toEqual([
      "backend/tool-runtime.sqlite",
      "backend/worldbooks.sqlite",
      "llm-chat/session-repository.sqlite",
    ]);
    const archivedTools = path.join(directory, "tools.sqlite");
    await fs.writeFile(
      archivedTools,
      await zip.file("backend/tool-runtime.sqlite")!.async("nodebuffer")
    );
    const { DatabaseSync } = await import("node:sqlite");
    const copy = new DatabaseSync(archivedTools, { readOnly: true });
    try {
      expect(
        JSON.parse(
          String(
            copy
              .prepare("SELECT result_json FROM tool_results WHERE task_id=?")
              .get(task.id)?.result_json
          )
        )
      ).toBe("saved in WAL");
    } finally {
      copy.close();
    }
    expect(
      Object.keys(zip.files).filter((name) => /session-repository/.test(name))
    ).toEqual(["llm-chat/session-repository.sqlite"]);
    const filename = path.join(directory, "snapshot.zip");
    await fs.writeFile(filename, bytes);
    await repository.save({
      operationId: "after-config-save",
      expectedRevision: receipt.revision,
      session: { ...document, name: "Later" },
    });
    const currentBook = await books.read("book");
    await books.write({
      operationId: "update-book",
      changes: [
        {
          id: "book",
          expectedRevision: currentBook.revision,
          metadata: { name: "Later" },
        },
      ],
    });
    await importZip(filename);
    expect((await books.read("book")).metadata.name).toBe("Accepted");
    expect((await repository.get(document.id))?.index.name).toBe("Accepted");
    expect(
      (await repository.get(document.id))?.index.repositoryRevision
    ).toBeGreaterThan(receipt.revision);
    expect((await tools.read(task.id)).snapshot.result).toBe("saved in WAL");
    service = new ConfigArchive(root, "test", { file: 128 }, transport);
    await expect(run("export_all_configs_to_zip")).rejects.toThrow(
      "读取配置文件失败"
    );
    expect(await inputs.status()).toEqual([]);
    expect(
      (await fs.readdir(path.join(root, "backend/repository-inputs"))).filter(
        (name) => !name.startsWith("journal.sqlite")
      )
    ).toEqual([]);
  } finally {
    await archives.shutdown();
    await fileTransaction.close();
    await books.shutdown();
    await tools.shutdown();
    await repository.close();
  }
});

it("rejects a tool-only archive before writing unrelated settings", async () => {
  await write("module/config.json", "original");
  const zip = await archive({
    "backend/tool-runtime.sqlite": "unpaired",
    "module/config.json": "changed",
  });
  await expect(importZip(zip)).rejects.toThrow("配套会话数据库");
  expect(await fs.readFile(path.join(root, "module/config.json"), "utf8")).toBe(
    "original"
  );
  await expect(
    fs.stat(path.join(root, "backend/tool-runtime.sqlite"))
  ).rejects.toMatchObject({ code: "ENOENT" });
});
