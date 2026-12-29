// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { textMessageParts } from "../../shared/chat/content";
import {
  createSessionRepositoryClient,
  expandSessionChanges,
  type SessionRepositoryRpc,
} from "../../shared/runtime/sessions";
import { BackendServices } from "../services";

it("reconstructs committed edits, branch deletion and undo across readers without resending untouched bodies", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-session-changes-"));
  const services = new BackendServices({ root });
  try {
    await services.initialize();
    const client = createSessionRepositoryClient({
      async call<M extends keyof SessionRepositoryRpc>(
        method: M,
        params: SessionRepositoryRpc[M]["params"]
      ) {
        return JSON.parse(JSON.stringify(await services.call(method, params)));
      },
    });
    const id = "changes";
    const node = (
      id: string,
      parentId: string | null,
      childrenIds: string[]
    ) => ({
      id,
      parentId,
      childrenIds,
      status: "complete" as const,
      role: "user" as const,
      content: textMessageParts(id === "other" ? "untouched".repeat(4096) : id),
    });
    await client.save({
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      session: {
        id,
        name: id,
        createdAt: "2026-12-29",
        updatedAt: "2026-12-29",
        messageCount: 3,
        rootNodeId: "root",
        activeLeafId: "leaf",
        history: [],
        historyIndex: -1,
        nodes: {
          root: node("root", null, ["parent", "other"]),
          parent: node("parent", "root", ["leaf"]),
          leaf: node("leaf", "parent", []),
          other: node("other", "root", []),
        },
      },
    });
    const first = (await client.get(id))!;
    const edit = {
      id,
      operationId: crypto.randomUUID(),
      expectedRevision: 1,
      mutation: { kind: "edit" as const, nodeId: "leaf", content: "new text" },
    };
    const accepted = await client.mutateTree({
      ...edit,
      baseHash: first.contentHash,
    });
    expect(JSON.stringify(accepted)).not.toContain("untouched");
    const edited = expandSessionChanges(first.detail, accepted.changes!);
    expect(edited).toEqual(await services.sessions.get(id));
    // Losing the projection hint on retry must not execute a second edit.
    expect((await client.mutateTree(edit)).snapshot).toEqual(edited);
    const deleted = await client.mutateTree({
      id,
      operationId: crypto.randomUUID(),
      expectedRevision: 2,
      baseHash: edited.contentHash,
      mutation: { kind: "delete", nodeId: "parent" },
    });
    expect(expandSessionChanges(edited.detail, deleted.changes!)).toEqual(
      await services.sessions.get(id)
    );
    const undo = await client.mutateTree({
      id,
      operationId: crypto.randomUUID(),
      expectedRevision: 3,
      baseHash: deleted.receipt.contentHash,
      mutation: { kind: "undo" },
    });
    const latest = await services.sessions.get(id);
    const catchUp = await client.readChanges(id, first.contentHash);
    if (!catchUp || !("baseHash" in catchUp)) throw Error("Expected a delta");
    expect(JSON.stringify(catchUp)).not.toContain("untouched");
    expect(expandSessionChanges(first.detail, catchUp)).toEqual(latest);
    expect(latest?.detail.nodes.leaf.content).toEqual(
      textMessageParts("new text")
    );
    expect(undo.receipt.revision).toBe(4);
    expect(await client.readChanges(id, "expired")).toEqual(latest);
  } finally {
    await services.shutdown();
    await fs.rm(root, { recursive: true, force: true });
  }
});
