// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { createWorldbooksState } from "./worldbook-state";
import { createWorldbookEditor } from "../composables/useWorldbookEditor";
import type { STWorldbook } from "../../../shared/worldbook/types";
import type {
  WorldbookSnapshot,
  WorldbooksWrite,
  WorldbooksReceipt,
} from "@/shared/runtime/worldbooks";
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const book = (value = "fact"): STWorldbook => ({
  entries: {
    "0": {
      uid: 0,
      key: [],
      keysecondary: [],
      content: value,
      constant: true,
      selective: false,
      order: 100,
      position: 0,
      disable: false,
      probability: 100,
      depth: 4,
    },
  },
});
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).forEach((stop) => stop());
});
function fixture() {
  let revision = 0;
  const records = new Map<string, WorldbookSnapshot>(),
    receipts = new Map<string, WorldbooksReceipt>();
  for (const id of ["first", "second"])
    records.set(id, {
      revision: String(++revision),
      content: book(id),
      metadata: {
        id,
        name: id,
        entryCount: 1,
        createdAt: "now",
        updatedAt: "now",
      },
    });
  const client = {
    list: vi.fn(async () => ({
      revision: String(revision),
      items: [...records.values()].map((item) => ({
        ...clone(item.metadata),
        revision: item.revision,
      })),
    })),
    read: vi.fn(async (id: string) => {
      if (!records.has(id))
        throw Object.assign(new Error("世界书已删除"), {
          code: "WORLDBOOK_MISSING",
        });
      return clone(records.get(id)!);
    }),
    write: vi.fn(
      async (command: WorldbooksWrite): Promise<WorldbooksReceipt> => {
        if (receipts.has(command.operationId))
          return clone(receipts.get(command.operationId)!);
        for (const change of command.changes)
          if (
            (records.get(change.id)?.revision ?? null) !==
            change.expectedRevision
          )
            throw Object.assign(new Error("世界书已更新，当前编辑已保留"), {
              code: "WORLDBOOK_CONFLICT",
            });
        const results: WorldbooksReceipt["results"] = [];
        for (const change of command.changes) {
          if (change.delete) {
            records.delete(change.id);
            results.push({ id: change.id, revision: null });
            continue;
          }
          const before = records.get(change.id),
            content = clone(change.content ?? before!.content);
          const metadata = {
            id: change.id,
            name: change.id,
            entryCount: Object.keys(content.entries).length,
            createdAt: "now",
            updatedAt: "now",
            ...before?.metadata,
            ...change.metadata,
          };
          records.set(change.id, {
            metadata,
            content,
            revision: String(++revision),
          });
          results.push({ id: change.id, revision: String(revision) });
        }
        const receipt = { revision: String(++revision), results };
        receipts.set(command.operationId, receipt);
        return clone(receipt);
      }
    ),
  };
  const state = createWorldbooksState(client);
  const editor = createWorldbookEditor(state);
  cleanup.push(editor.dispose);
  return { client, state, editor, records };
}
// Protect editor identity and draft/retry behavior, independent of file layout and UI wording.
it("opens without saving, keeps an old editor version after another window updates and preserves its failed draft", async () => {
  const { state, editor, client } = fixture();
  await state.loadWorldbooks();
  await editor.open("first");
  expect(client.write).not.toHaveBeenCalled();
  const stale = (await client.read("first")).revision;
  await client.write({
    operationId: "external",
    changes: [
      { id: "first", expectedRevision: stale, content: book("external") },
    ],
  });
  await state.loadWorldbooks();
  editor.currentBook.value!.entries[0].content = "draft";
  await expect(editor.captureSave()()).rejects.toMatchObject({
    code: "WORLDBOOK_CONFLICT",
  });
  expect(editor.currentBook.value!.entries[0].content).toBe("draft");
  expect(editor.saveError.value).toContain("已保留");
  await editor.open("second");
  await editor.open("first");
  expect(editor.currentBook.value!.entries[0].content).toBe("draft");
  await editor.open("first", true);
  expect(editor.currentBook.value!.entries[0].content).toBe("external");
});
it("keeps delayed saves tied to their book while switching and ignores a read that arrives after the next selection", async () => {
  const { client, editor, records } = fixture();
  await editor.open("first");
  editor.currentBook.value!.entries[0].content = "edited first";
  const delayed = editor.captureSave();
  await editor.open("second");
  await delayed();
  expect(records.get("first")!.content.entries[0].content).toBe("edited first");
  expect(records.get("second")!.content.entries[0].content).toBe("second");
  const read = client.read.getMockImplementation()!;
  let release!: (value: WorldbookSnapshot) => void;
  client.read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      })
  );
  const slow = editor.open("first");
  await editor.open("second");
  release(await read("first"));
  await slow;
  expect(editor.currentBook.value!.entries[0].content).toBe("second");
});
it("submits a two-book move with fixed versions and keeps a queued autosave from putting the moved entry back", async () => {
  const { editor, records, client } = fixture();
  await editor.open("first");
  const delayed = editor.captureSave();
  await editor.transfer("second", 0, true);
  await delayed();
  expect(records.get("first")!.content.entries).toEqual({});
  expect(
    Object.values(records.get("second")!.content.entries).map(
      (entry) => entry.content
    )
  ).toEqual(["second", "first"]);
  expect(client.write).toHaveBeenCalledTimes(1);
  expect(client.write.mock.calls[0][0].changes.map((item) => item.id)).toEqual([
    "second",
    "first",
  ]);
});
it("retries an uncertain import and deletion with their original operation identities even after a catalogue refresh", async () => {
  const { client, state, records } = fixture();
  const write = client.write.getMockImplementation()!;
  client.write.mockImplementationOnce(async (command) => {
    await write(command);
    throw new Error("reply lost");
  });
  await expect(state.importWorldbook("new", book())).rejects.toThrow(
    "reply lost"
  );
  const original = clone(client.write.mock.calls[0][0]);
  await state.loadWorldbooks();
  const id = await state.importWorldbook("new", book());
  expect(client.write.mock.calls[1][0]).toEqual(original);
  expect(
    [...records.values()].filter((item) => item.metadata.name === "new")
  ).toHaveLength(1);
  client.write.mockImplementationOnce(async (command) => {
    await write(command);
    throw new Error("reply lost");
  });
  await expect(state.deleteWorldbook(id)).rejects.toThrow("reply lost");
  const deletion = clone(
    client.write.mock.calls[client.write.mock.calls.length - 1][0]
  );
  await state.loadWorldbooks();
  await state.deleteWorldbook(id);
  expect(
    client.write.mock.calls[client.write.mock.calls.length - 1][0]
  ).toEqual(deletion);
});
it("discards a rejected local draft on explicit reload without replaying it on an unrelated save", async () => {
  const { state, editor, client, records } = fixture();
  await editor.open("first");
  editor.currentBook.value!.entries[0].content = "discarded";
  client.write.mockRejectedValueOnce(new Error("offline"));
  await expect(editor.captureSave()()).rejects.toThrow("offline");
  await editor.open("first", true);
  await state.renameWorldbook("second", "renamed");
  expect(records.get("first")!.content.entries[0].content).toBe("first");
  expect(client.write).toHaveBeenCalledTimes(2);
});
