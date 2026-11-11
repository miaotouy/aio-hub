// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorldbooksRepository } from "./repository";
import { openSessionDatabase } from "../chat/database";
import { ChatContextConfiguration } from "../chat/context-configuration";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import type { STWorldbook } from "../../shared/worldbook/types";
import type { WorldbooksWrite } from "../../shared/runtime/worldbooks";
let root: string;
const owners: WorldbooksRepository[] = [];
const create = (changed?: () => void) => {
  const owner = new WorldbooksRepository(root, changed);
  owners.push(owner);
  return owner;
};
const content = (text = "fact"): STWorldbook => ({
  entries: {
    "0": {
      uid: 0,
      key: ["key"],
      keysecondary: [],
      content: text,
      constant: true,
      selective: false,
      order: 100,
      position: 0,
      disable: false,
      probability: 100,
      depth: 4,
    },
  },
  metadata: { extension: { keep: true } },
});
async function put(relative: string, text: string | Buffer) {
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, text);
}
async function insert(owner: WorldbooksRepository, id = "book") {
  await owner.write({
    operationId: "create-" + id,
    changes: [
      {
        id,
        expectedRevision: null,
        metadata: { name: id },
        content: content(),
      },
    ],
  });
  return owner.read(id);
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-worldbooks-"));
});
afterEach(async () => {
  await Promise.all(owners.splice(0).map((owner) => owner.shutdown()));
  await fs.rm(root, { recursive: true, force: true });
});
// Protect the public atomic edit/receipt contract, migration bytes and shared execution source.
it("backs up the current source byte-for-byte, retains extension data and discovers unindexed books", async () => {
  const index = Buffer.from(
    "\uFEFF" +
      JSON.stringify({
        version: "1.0.0",
        future: { keep: true },
        worldbooks: [{ id: "book", name: "index name", extra: 123 }],
      })
  );
  const bytes = Buffer.from("\uFEFF" + JSON.stringify(content()));
  await put("st-worldbook-manager/worldbooks-index.json", index);
  await put("st-worldbook-manager/worldbooks/book.json", bytes);
  await put(
    "st-worldbook-manager/worldbooks/orphan.json",
    JSON.stringify(content("orphan"))
  );
  await put(
    "llm-chat/worldbooks-index.json",
    JSON.stringify({ worldbooks: [] })
  );
  const owner = create();
  expect((await owner.list()).items.map((item) => item.id)).toEqual([
    "book",
    "orphan",
  ]);
  const saved = await owner.read("book");
  expect(saved.metadata).toMatchObject({
    name: "index name",
    extra: 123,
    entryCount: 1,
  });
  expect(saved.content).toEqual(content());
  for (const [relative, original] of [
    ["worldbooks-index.json", index],
    ["worldbooks/book.json", bytes],
  ] as const)
    expect(
      (
        await fs.readFile(
          path.join(
            root,
            "backend/worldbooks-legacy/st-worldbook-manager",
            relative
          )
        )
      ).equals(original)
    ).toBe(true);
  await owner.write({
    operationId: "rename",
    changes: [
      {
        id: "book",
        expectedRevision: saved.revision,
        metadata: { name: "renamed" },
      },
    ],
  });
  expect(
    (
      await fs.readFile(
        path.join(root, "st-worldbook-manager/worldbooks/book.json")
      )
    ).equals(bytes)
  ).toBe(true);
  expect(
    (await new ChatContextConfiguration(root).worldbooks(["book"]))[0]
  ).toMatchObject({ metadata: { name: "renamed", extension: { keep: true } } });
});
it("migrates the old chat location without moving source files and exposes missing indexed content", async () => {
  await put(
    "llm-chat/worldbooks-index.json",
    JSON.stringify({
      worldbooks: [
        { id: "book", name: "legacy" },
        { id: "missing", name: "missing" },
      ],
    })
  );
  await put("llm-chat/worldbooks/book.json", JSON.stringify(content()));
  await put(
    "st-worldbook-manager/worldbooks/additional.json",
    JSON.stringify(content("additional"))
  );
  const owner = create();
  expect((await owner.list()).items.map((item) => item.id)).toEqual([
    "book",
    "missing",
    "additional",
  ]);
  expect((await owner.read("book")).metadata.name).toBe("legacy");
  await expect(owner.read("missing")).rejects.toMatchObject({
    code: "WORLDBOOK_CONTENT_MISSING",
  });
  expect(
    await fs.readFile(path.join(root, "llm-chat/worldbooks/book.json"), "utf8")
  ).toBe(JSON.stringify(content()));
});
it("serializes independent editors, preserves new versions for identical values and replays receipts after reopen", async () => {
  const changed = vi.fn(),
    first = create(changed),
    second = create();
  const baseline = await insert(first);
  const command: WorldbooksWrite = {
    operationId: "edit",
    changes: [
      {
        id: "book",
        expectedRevision: baseline.revision,
        content: content("new"),
      },
    ],
  };
  const receipt = await first.write(command);
  await expect(
    second.write({ ...command, operationId: "stale" })
  ).rejects.toMatchObject({ code: "WORLDBOOK_CONFLICT" });
  const newer = await second.write({
    operationId: "same",
    changes: [
      { ...command.changes[0], expectedRevision: receipt.results[0].revision },
    ],
  });
  expect(newer.results[0].revision).not.toBe(receipt.results[0].revision);
  await first.shutdown();
  owners.splice(owners.indexOf(first), 1);
  const reopened = create();
  expect(await reopened.write(command)).toEqual(receipt);
  expect((await reopened.read("book")).revision).toBe(
    newer.results[0].revision
  );
  await expect(
    reopened.write({
      ...command,
      changes: [{ ...command.changes[0], content: content("other") }],
    })
  ).rejects.toMatchObject({ code: "WORLDBOOK_OPERATION_CONFLICT" });
  expect(changed).toHaveBeenCalledTimes(2);
});
it("commits two-book moves and batch deletions atomically, refusing a stale target before changing either book", async () => {
  const owner = create(),
    source = await insert(owner, "source"),
    target = await insert(owner, "target");
  const updated = await owner.write({
    operationId: "target-new",
    changes: [
      {
        id: "target",
        expectedRevision: target.revision,
        content: content("target-new"),
      },
    ],
  });
  const sourceChange = {
    id: "source",
    expectedRevision: source.revision,
    content: { entries: {} },
  };
  await expect(
    owner.write({
      operationId: "stale-move",
      changes: [
        sourceChange,
        {
          id: "target",
          expectedRevision: target.revision,
          content: content("moved"),
        },
      ],
    })
  ).rejects.toMatchObject({ code: "WORLDBOOK_CONFLICT" });
  expect((await owner.read("source")).content).toEqual(content());
  const receipt = await owner.write({
    operationId: "move",
    changes: [
      sourceChange,
      {
        id: "target",
        expectedRevision: updated.results[0].revision,
        content: content("moved"),
      },
    ],
  });
  expect((await owner.read("source")).metadata.entryCount).toBe(0);
  expect((await owner.read("target")).content).toEqual(content("moved"));
  const remove: WorldbooksWrite = {
    operationId: "delete",
    changes: receipt.results.map((item) => ({
      id: item.id,
      expectedRevision: item.revision,
      delete: true,
    })),
  };
  const deletion = await owner.write(remove);
  expect((await owner.list()).items).toEqual([]);
  expect(await owner.write(remove)).toEqual(deletion);
  await expect(
    new ChatContextConfiguration(root).worldbooks(["source"])
  ).rejects.toThrow("已删除");
});
it("preserves malformed sources, retries after repair and rejects invalid edits without changing saved values", async () => {
  await put("st-worldbook-manager/worldbooks-index.json", "broken");
  const owner = create();
  await expect(owner.list()).rejects.toMatchObject({
    code: "WORLDBOOK_INVALID",
  });
  expect(
    await fs.readFile(
      path.join(root, "st-worldbook-manager/worldbooks-index.json"),
      "utf8"
    )
  ).toBe("broken");
  await put(
    "st-worldbook-manager/worldbooks-index.json",
    JSON.stringify({ worldbooks: [] })
  );
  const baseline = await insert(owner);
  await expect(
    owner.write({
      operationId: "invalid",
      changes: [
        {
          id: "../escape",
          expectedRevision: baseline.revision,
          content: content(),
        },
      ],
    })
  ).rejects.toMatchObject({ code: "WORLDBOOK_INVALID" });
  expect((await owner.read("book")).revision).toBe(baseline.revision);
});
it("serves the public RPC and publishes notifications only after an accepted transaction", async () => {
  const changed = vi.fn();
  const owner = new BackgroundRuntimeServices(
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    changed
  );
  const call = (method: string, payload: unknown) =>
    owner.dispatch(
      {
        protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
        id: crypto.randomUUID(),
        method,
        payload,
      },
      {}
    );
  try {
    await owner.backend!.initialize();
    await owner.backend!.startup.start();
    expect((await call("worldbooks.list", null)).ok).toBe(true);
    const command = {
      operationId: "rpc",
      changes: [
        {
          id: "book",
          expectedRevision: null,
          metadata: { name: "RPC" },
          content: content(),
        },
      ],
    };
    expect((await call("worldbooks.write", command)).ok).toBe(true);
    expect((await call("worldbooks.write", command)).ok).toBe(true);
    expect(
      (await call("worldbooks.read", { id: "book" })).result
    ).toMatchObject({ metadata: { name: "RPC" } });
    expect(changed).toHaveBeenCalledTimes(1);
    expect((await call("worldbooks.list", {})).error?.code).toBe(
      "WORLDBOOK_INVALID"
    );
  } finally {
    await owner.shutdown();
  }
});

it("bounds a requested batch before materializing its documents and counts duplicate bindings once", async () => {
  const owner = create();
  await insert(owner, "bounded");
  await expect(owner.readMany(["bounded"], undefined, 1)).rejects.toMatchObject(
    { code: "WORLDBOOK_TOO_LARGE" }
  );
  expect(
    await owner.readMany(["bounded", "bounded"], undefined, 4096)
  ).toHaveLength(1);
  expect((await owner.read("bounded")).metadata.name).toBe("bounded");
});

it("resolves concurrent import names and equivalent content atomically with durable receipt reuse", async () => {
  const first = create(),
    second = create();
  const op = "import-one";
  const input = [{ name: "Shared", content: content() }];
  const [a, b] = await Promise.all([
    first.importMany(op, input),
    second.importMany("import-two", input),
  ]);
  expect(a.ids).toEqual(b.ids);
  expect(a.created.length + b.created.length).toBe(1);
  expect((await first.list()).items).toHaveLength(1);
  expect(await first.importMany(op, input)).toEqual(a);
  await expect(
    first.importMany(op, [{ name: "changed", content: content() }])
  ).rejects.toMatchObject({ code: "WORLDBOOK_OPERATION_CONFLICT" });
  const renamed = await first.importMany("import-three", [
    { name: "Shared", content: content("other") },
    { name: "Shared", content: content("other") },
  ]);
  expect(renamed.ids[0]).toBe(renamed.ids[1]);
  expect(renamed.created).toHaveLength(1);
  expect((await first.list()).items.map((item) => item.name)).toEqual([
    "Shared",
    "Shared (1)",
  ]);
});

it("prunes accumulated edit receipts with the next accepted write and keeps that receipt replayable after restart", async () => {
  const owner = create();
  const book = await insert(owner);
  const db = await openSessionDatabase(
    path.join(root, "backend/worldbooks.sqlite")
  );
  try {
    db.exec("BEGIN IMMEDIATE");
    const insert = db.prepare("INSERT INTO worldbook_operations VALUES(?,?,?)");
    for (let index = 0; index < 200; index++)
      insert.run("legacy-" + index, "old", "{}");
    db.exec("COMMIT");
    const command: WorldbooksWrite = {
      operationId: "bounded",
      changes: [
        {
          id: "book",
          expectedRevision: book.revision,
          metadata: { name: "Edited" },
        },
      ],
    };
    const receipt = await owner.write(command);
    expect(
      db.prepare("SELECT count(*) AS total FROM worldbook_operations").get()
        ?.total
    ).toBe(64);
    expect(await create().write(command)).toEqual(receipt);
    expect((await owner.read("book")).metadata.name).toBe("Edited");
  } finally {
    db.close();
  }
});

it("bounds accumulated import receipts on the next accepted import and replays recent imports after restart", async () => {
  const owner = create();
  const input = [{ name: "Shared", content: content() }];
  const initial = await owner.importMany("initial-import", input);
  const baseline = await owner.list();
  const db = await openSessionDatabase(
    path.join(root, "backend/worldbooks.sqlite")
  );
  try {
    db.exec("BEGIN IMMEDIATE");
    const insert = db.prepare("INSERT INTO worldbook_imports VALUES(?,?,?)");
    for (let index = 0; index < 200; index++)
      insert.run("legacy-" + index, "old", "{}");
    db.exec("COMMIT");
    const receipt = await owner.importMany("bounded-import", input);
    expect(receipt).toEqual({ ids: initial.ids, created: [] });
    expect(await owner.list()).toEqual(baseline);
    expect(
      db.prepare("SELECT count(*) AS total FROM worldbook_imports").get()?.total
    ).toBe(64);
    await owner.shutdown();
    expect(await create().importMany("bounded-import", input)).toEqual(receipt);
    await expect(
      create().importMany("bounded-import", [
        { name: "changed", content: content() },
      ])
    ).rejects.toMatchObject({ code: "WORLDBOOK_OPERATION_CONFLICT" });
  } finally {
    db.close();
  }
});
