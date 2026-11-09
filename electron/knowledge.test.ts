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

import { expect, it } from "vitest";
import { Knowledge } from "./knowledge";
import { Recall } from "./recall";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

it("loads the named addon export lazily and shares initialization across commands", async () => {
  const calls: string[] = [];
  const service = new Knowledge("data", "app", (file) => {
    calls.push(file);
    return {
      KnowledgeRuntime: class {
        async initialize() {
          calls.push("initialize");
        }
        async execute(command: string, args: string) {
          calls.push(command + ":" + args);
          return '{"ok":true}';
        }
      },
    };
  });

  expect(calls).toEqual([]);
  expect(await service.run("knowledge_list_libraries", {})).toEqual({
    ok: true,
  });
  expect(
    await service.run("knowledge_search", { request: { query: "x" } })
  ).toEqual({
    ok: true,
  });
  expect(calls[0]).toContain("native-runtime");
  expect(calls.filter((value) => value === "initialize")).toHaveLength(1);
  await service.shutdown();
});

it("drains initialization and in-flight commands, then rejects new work", async () => {
  const init = deferred();
  const execute = deferred();
  const service = new Knowledge("data", "app", () => ({
    KnowledgeRuntime: class {
      async initialize() {
        await init.promise;
      }
      async execute() {
        await execute.promise;
        return "null";
      }
    },
  }));

  const operation = service.run("knowledge_list_libraries", {});
  expect(service.hasPendingOperations).toBe(true);
  let stopped = false;
  const shutdown = service.shutdown().then(() => (stopped = true));
  await Promise.resolve();
  expect(stopped).toBe(false);
  init.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(stopped).toBe(false);
  execute.resolve();
  await operation;
  await shutdown;
  expect(service.hasPendingOperations).toBe(false);
  await expect(service.run("knowledge_list_libraries", {})).rejects.toThrow(
    "shutting down"
  );
});

it("retries initialization after an addon initialization failure", async () => {
  let attempts = 0;
  const service = new Knowledge("data", "app", () => ({
    KnowledgeRuntime: class {
      async initialize() {
        attempts += 1;
        if (attempts === 1) throw new Error("initialization failed");
      }
      async execute() {
        return "null";
      }
    },
  }));

  await expect(service.initialize()).rejects.toThrow("initialization failed");
  await service.initialize();
  expect(attempts).toBe(2);
  await service.shutdown();
});

it("excludes accepted native work and freezes direct commands until the matching archive releases", async () => {
  const started = deferred(),
    release = deferred();
  const service = new Knowledge("data", "app", () => ({
    KnowledgeRuntime: class {
      async initialize() {}
      async archive() {}
      async execute() {
        started.resolve();
        await release.promise;
        return "null";
      }
    },
  }));
  const pending = service.run("knowledge_list_libraries", {});
  await started.promise;
  const id = crypto.randomUUID();
  expect(await service.archive({ action: "begin", id, mode: "capture" })).toBe(
    "busy"
  );
  release.resolve();
  await pending;
  expect(await service.archive({ action: "begin", id, mode: "capture" })).toBe(
    "ready"
  );
  await expect(
    service.run("knowledge_create_library", { name: "Blocked" })
  ).rejects.toThrow();
  await expect(service.initialize()).rejects.toThrow();
  expect(
    await service.archive({ action: "end", id: crypto.randomUUID() })
  ).toBe("changed");
  expect(await service.archive({ action: "end", id })).toBe("ready");
  await expect(service.run("knowledge_list_libraries", {})).resolves.toBeNull();
  await service.shutdown();
});
it("keeps an interrupted restore frozen until backend recovery and reinitializes the restored schema", async () => {
  let initialized = 0;
  const service = new Knowledge("data", "app", () => ({
    KnowledgeRuntime: class {
      async initialize() {
        initialized++;
      }
      async archive() {}
      async execute() {
        return "null";
      }
    },
  }));
  await service.initialize();
  expect(
    await service.archive({
      action: "begin",
      id: crypto.randomUUID(),
      mode: "restore",
    })
  ).toBe("ready");
  service.resetArchiveOwner();
  await expect(service.run("knowledge_list_libraries", {})).rejects.toThrow();
  expect(
    await service.archive({ action: "recover", id: crypto.randomUUID() })
  ).toBe("ready");
  await service.run("knowledge_list_libraries", {});
  expect(initialized).toBe(2);
  await service.shutdown();
});

it("retains Knowledge admission throughout legacy Recall conversion and rejects conversion while archived", async () => {
  const started = deferred(),
    release = deferred();
  const knowledge = new Knowledge("data", "app", () => ({
    KnowledgeRuntime: class {
      async initialize() {}
      async archive() {}
      async execute() {
        return "null";
      }
    },
  }));
  const recall = new Recall(
    "data",
    "app",
    () => ({
      RecallRuntime: class {
        async initialize() {}
        drainEvents() {
          return [];
        }
        async execute() {
          started.resolve();
          await release.promise;
          return "null";
        }
      },
    }),
    undefined,
    (action) => knowledge.withAccess(action)
  );
  const pending = recall.run("recall_import_legacy_backup_to_knowledge", {
    sourcePath: "fixture.zip",
  });
  await started.promise;
  const id = crypto.randomUUID();
  expect(
    await knowledge.archive({ action: "begin", id, mode: "capture" })
  ).toBe("busy");
  release.resolve();
  await pending;
  expect(
    await knowledge.archive({ action: "begin", id, mode: "capture" })
  ).toBe("ready");
  await expect(
    recall.run("recall_import_legacy_backup_to_knowledge", {
      sourcePath: "fixture.zip",
    })
  ).rejects.toThrow();
  expect(await knowledge.archive({ action: "end", id })).toBe("ready");
  await recall.shutdown();
  await knowledge.shutdown();
});
