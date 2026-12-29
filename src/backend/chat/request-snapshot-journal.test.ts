// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { SessionRepository } from "./repository";
import { openSessionDatabase } from "./database";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ChatRequestAttemptSnapshot } from "../../shared/chat/types/requestSnapshot";
import {
  SNAPSHOT_LIMITS,
  snapshotBytes,
} from "./execution/request-snapshot-repository";

// These tests protect multi-owner record retention, clear epochs and restore boundaries.
let root: string, owner: SessionRepository;
const document = (id = "session"): SessionDocument => ({
  id,
  name: "Snapshot session",
  messageCount: 0,
  createdAt: "2026-11-08",
  updatedAt: "2026-11-08",
  rootNodeId: "root",
  activeLeafId: "root",
  history: [],
  historyIndex: -1,
  nodes: {
    root: {
      id: "root",
      parentId: null,
      childrenIds: [],
      content: [],
      role: "system",
      status: "complete",
    },
  },
});
const attempt = (
  id: string,
  patch: Partial<ChatRequestAttemptSnapshot> = {}
): ChatRequestAttemptSnapshot => ({
  sessionId: "session",
  requestId: "request",
  attemptId: id,
  attemptIndex: 1,
  assistantNodeIds: ["assistant"],
  startedAt: 1,
  status: "completed",
  captureQuality: "complete",
  inputHash: "hash",
  messages: [],
  sources: [],
  providerUsageStatus: "missing",
  route: {
    logicalProfileId: "profile",
    logicalModelId: "model",
    actualProfileId: "actual",
    actualModelId: "model",
    providerType: "openai",
  },
  ...patch,
});
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-snapshot-journal-"));
  owner = new SessionRepository(root);
  await owner.save({
    session: document(),
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
});
afterEach(async () => {
  await owner?.close();
  if (path.dirname(root) === os.tmpdir())
    await fs.rm(root, { recursive: true, force: true });
});
const records = async () => (await owner.readSnapshots("session"))!.attempts;

it("retains long-loop text previews across restart and imports snapshots larger than the old session budget", async () => {
  const epoch = await owner.snapshots.prepare("session");
  const messages = Array.from({ length: 80 }, () => ({
    role: "user",
    wireHash: "hash",
    sourceKeys: [],
    parts: [
      {
        kind: "text" as const,
        contentHash: "hash",
        sourceKeys: [],
        textState: "full" as const,
        textPreview: "段落".repeat(4096),
      },
    ],
  }));
  for (let i = 0; i < 4; i++)
    await owner.snapshots.save(
      attempt("long" + i, { startedAt: i, messages }),
      epoch
    );
  const file = (await owner.readSnapshots("session"))!;
  expect(snapshotBytes(file)).toBeGreaterThan(4 * 1024 * 1024);
  await owner.close();
  owner = new SessionRepository(root);
  expect((await records()).map((a) => a.messages)).toEqual(
    Array(4).fill(messages)
  );

  await owner.save({
    session: document("legacy"),
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  await fs.mkdir(path.join(root, "llm-chat/request-snapshots"), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(root, "llm-chat/request-snapshots/legacy.json"),
    JSON.stringify({
      ...file,
      sessionId: "legacy",
      attempts: file.attempts.map((a) => ({ ...a, sessionId: "legacy" })),
    })
  );
  const history = await owner.readSnapshotHistory("legacy");
  expect(history.attempts.map((row) => row.messageCount)).toEqual([
    80, 80, 80, 80,
  ]);
  expect(snapshotBytes(history)).toBeLessThan(4096);
  expect(
    (await owner.snapshots.readAttempt("legacy", "long2"))?.messages
  ).toEqual(messages);
  expect(
    (await owner.readSnapshots("legacy"))?.attempts.map((a) => a.messages)
  ).toEqual(Array(4).fill(messages));
});

it("keeps older row indexes selectable with the same status, model and cache usage", async () => {
  const epoch = await owner.snapshots.prepare("session");
  await owner.snapshots.save(
    attempt("older", {
      triggerNodeId: "user",
      providerUsage: {
        promptTokens: 10,
        completionTokens: 2,
        totalTokens: 12,
        promptTokensDetails: { cachedTokens: 5 },
        reportedUsageFields: { prompt_tokens: 10 },
      },
    }),
    epoch
  );
  const expected = await owner.readSnapshotHistory("session");
  const db = await openSessionDatabase(
    path.join(root, "llm-chat/session-repository.sqlite")
  );
  try {
    db.exec(`UPDATE request_snapshot_attempts SET anchor_json=json_remove(anchor_json,
      '$.triggerNodeId', '$.status', '$.model', '$.messageCount', '$.providerUsage')`);
  } finally {
    db.close();
  }
  expect(await owner.readSnapshotHistory("session")).toEqual(expected);
});

it("merges concurrent captures and usage supplements, reserves shared retry indices and replays identical writes", async () => {
  const [epochA, epochB] = await Promise.all([
    owner.snapshots.prepare("session"),
    owner.snapshots.prepare("session"),
  ]);
  expect(epochB).toBe(epochA);
  const indices = await Promise.all(
    Array.from({ length: 3 }, () =>
      owner.snapshots.reserve("session", "request", epochA)
    )
  );
  expect(indices).toEqual([1, 2, 3]);
  await Promise.all(
    indices.map((index) =>
      owner.snapshots.save(
        attempt("attempt" + index, { attemptIndex: index, startedAt: index }),
        epochA
      )
    )
  );
  const updated = attempt("attempt1", {
    estimatedUsage: {
      promptTokens: 2,
      completionTokens: 3,
      totalTokens: 5,
      isLocalEstimated: true,
    },
  });
  await owner.snapshots.save(updated, epochB);
  expect((await records()).map((a) => a.attemptId)).toEqual([
    "attempt1",
    "attempt2",
    "attempt3",
  ]);
  expect((await records())[0].estimatedUsage?.totalTokens).toBe(5);
  const saved = await owner.readSnapshots("session");
  await owner.snapshots.save(updated, epochA);
  expect(await owner.readSnapshots("session")).toEqual(saved);
  await expect(
    owner.snapshots.save({ ...updated, requestId: "other-request" }, epochA)
  ).rejects.toMatchObject({ code: "REQUEST_SNAPSHOT_ATTEMPT_CONFLICT" });
});

it("drops delayed writes and reservations from every pre-clear owner, then accepts fresh captures", async () => {
  const epoch = await owner.snapshots.prepare("session");
  await owner.snapshots.save(attempt("before"), epoch);
  const clearOperation = crypto.randomUUID();
  await Promise.all([
    owner.snapshots.clear("session", clearOperation),
    owner.snapshots.save(attempt("late"), epoch),
  ]);
  await owner.snapshots.reserve("session", "request", epoch);
  expect(await records()).toEqual([]);
  const next = await owner.snapshots.prepare("session");
  expect(next).not.toBe(epoch);
  expect(await owner.snapshots.reserve("session", "request", next)).toBe(1);
  await owner.snapshots.save(attempt("fresh"), next);
  expect((await records()).map((a) => a.attemptId)).toEqual(["fresh"]);
  await owner.snapshots.clear("session", clearOperation);
  expect((await records()).map((a) => a.attemptId)).toEqual(["fresh"]);
});

it("keeps diagnostics across restart while expiring old capture owners and resuming saved retry indices", async () => {
  const epoch = await owner.snapshots.prepare("session");
  await owner.snapshots.save(attempt("saved", { attemptIndex: 4 }), epoch);
  await owner.close();
  owner = new SessionRepository(root);
  await owner.snapshots.save(attempt("late"), epoch);
  const next = await owner.snapshots.prepare("session");
  expect(next).not.toBe(epoch);
  expect((await records()).map((a) => a.attemptId)).toEqual(["saved"]);
  expect(await owner.snapshots.reserve("session", "request", next)).toBe(5);
});

it("expires captures through session deletion and recreation", async () => {
  const epoch = await owner.snapshots.prepare("session");
  const saved = (await owner.get("session"))!;
  await owner.delete({
    id: "session",
    expectedRevision: saved.index.repositoryRevision!,
    operationId: crypto.randomUUID(),
  });
  await expect(
    owner.snapshots.save(attempt("deleted"), epoch)
  ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
  await owner.importSession({
    session: document(),
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  await owner.snapshots.save(attempt("late"), epoch);
  expect(await records()).toEqual([]);
  const next = await owner.snapshots.prepare("session");
  await owner.snapshots.save(attempt("restored"), next);
  expect((await records()).map((a) => a.attemptId)).toEqual(["restored"]);
});

it("rotates restored capture epochs while merge preserves untouched sessions and their captures", async () => {
  const clearOperation = crypto.randomUUID();
  await owner.snapshots.clear("session", clearOperation);
  const epoch = await owner.snapshots.prepare("session");
  await owner.snapshots.save(attempt("archived"), epoch);
  const archive = await owner.exportRepository();
  const relative = path.relative(root, archive).split(path.sep).join("/");
  await owner.importRepository({
    operationId: crypto.randomUUID(),
    relative,
    merge: true,
  });
  expect(await owner.snapshots.prepare("session")).toBe(epoch);
  await owner.snapshots.save(
    attempt("after-merge", { requestId: "second" }),
    epoch
  );
  await owner.importRepository({
    operationId: crypto.randomUUID(),
    relative,
    merge: false,
  });
  await owner.snapshots.save(attempt("late"), epoch);
  expect((await records()).map((a) => a.attemptId)).toEqual(["archived"]);
  expect(await owner.snapshots.prepare("session")).not.toBe(epoch);
  await owner.snapshots.clear("session", clearOperation);
  expect((await records()).map((a) => a.attemptId)).toEqual(["archived"]);
});

it("bounds records on the backend and recovers corrupt legacy data through clear", async () => {
  const epoch = await owner.snapshots.prepare("session");
  await expect(async () =>
    owner.snapshots.save(attempt("invalid", { messages: [{} as never] }), epoch)
  ).rejects.toMatchObject({ code: "INVALID_REQUEST_SNAPSHOTS" });
  const large = attempt("large", {
    messages: [
      {
        role: "user",
        wireHash: "hash",
        sourceKeys: [],
        parts: [
          {
            kind: "text",
            contentHash: "hash",
            sourceKeys: [],
            textPreview: "字".repeat(SNAPSHOT_LIMITS.attemptBytes),
          },
        ],
      },
    ],
  });
  await owner.snapshots.save(large, epoch);
  expect(snapshotBytes((await records())[0])).toBeLessThanOrEqual(
    SNAPSHOT_LIMITS.attemptBytes
  );
  expect((await records())[0].messages[0].parts[0].textPreview).toBeUndefined();
  const largeSkips = attempt("large-skips", {
    presetConditionSkips: Array.from({ length: 12000 }, (_, index) => ({
      id: "a".repeat(196) + index,
      name: "b".repeat(160),
      index,
      condition: "native_only",
    })),
  });
  await owner.snapshots.save(largeSkips, epoch);
  const boundedSkips = (await records()).find(
    (item) => item.attemptId === "large-skips"
  );
  expect(boundedSkips?.captureQuality).toBe("partial");
  expect(snapshotBytes(boundedSkips)).toBeLessThanOrEqual(
    SNAPSHOT_LIMITS.attemptBytes
  );
  await Promise.all(
    Array.from({ length: SNAPSHOT_LIMITS.attempts + 2 }, (_, index) =>
      owner.snapshots.save(
        attempt("bounded" + index, {
          startedAt: index + 2,
          requestId: "req" + index,
        }),
        epoch
      )
    )
  );
  expect((await records()).map((a) => a.attemptId)).toEqual(
    Array.from(
      { length: SNAPSHOT_LIMITS.attempts },
      (_, i) => "bounded" + (i + 2)
    )
  );
  await owner.save({
    session: document("legacy"),
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  await fs.mkdir(path.join(root, "llm-chat/request-snapshots"), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(root, "llm-chat/request-snapshots/legacy.json"),
    "broken JSON",
    "utf8"
  );
  await expect(owner.snapshots.prepare("legacy")).rejects.toThrow();
  await owner.snapshots.clear("legacy");
  expect((await owner.readSnapshots("legacy"))!.attempts).toEqual([]);
  expect(await owner.snapshots.prepare("legacy")).toBeTruthy();
});

it("keeps branch-relative summaries after detail eviction, restart and portable import while ordinary edits preserve the capture owner's history", async () => {
  const original = document();
  for (const [id, parentId, role] of [
    ["u", "root", "user"],
    ["a", "u", "assistant"],
    ["other", "u", "assistant"],
    ["next", "a", "user"],
    ["reply", "next", "assistant"],
  ] as const) {
    original.nodes[id] = {
      ...original.nodes.root,
      id,
      parentId,
      role,
      childrenIds: [],
    };
    original.nodes[parentId].childrenIds.push(id);
  }
  const edit = await owner.save({
    session: original,
    expectedRevision: 1,
    operationId: crypto.randomUUID(),
  });
  const epoch = await owner.snapshots.prepare("session");
  const capture = (
    id: string,
    request: string,
    trigger: string,
    hash: string,
    time: number,
    index = 1
  ) =>
    owner.snapshots.save(
      attempt(id, {
        requestId: request,
        triggerNodeId: trigger,
        assistantNodeIds: [request],
        startedAt: time,
        attemptIndex: index,
        inputHash: hash,
        messages: [
          {
            role: "user",
            wireHash: hash,
            sourceKeys: ["s"],
            parts: [
              {
                kind: "text",
                contentHash: hash,
                textPreview: "private preview",
                sourceKeys: ["s"],
              },
            ],
          },
        ],
        sources: [
          {
            sourceKey: "s",
            occurrence: 0,
            sourceType: "recall",
            sourceId: "memory",
            sourceName: "写作约定",
            contentHash: hash,
            charLength: 7,
          },
        ],
      }),
      epoch
    );
  await capture("base", "a", "u", "old", 1);
  await capture("sibling", "other", "u", "new", 2);
  await capture("changed", "reply", "next", "new", 3);
  await capture("retry", "reply", "next", "new", 4, 2);
  for (let n = 0; n < SNAPSHOT_LIMITS.attempts + 1; n++)
    await capture("later" + n, "other", "u", "new", 5 + n, 2 + n);
  const renamed = await owner.save({
    session: { ...original, name: "编辑后" },
    expectedRevision: edit.revision,
    operationId: crypto.randomUUID(),
  });
  const changed = await owner.mutateTree({
    id: "session",
    operationId: crypto.randomUUID(),
    expectedRevision: renamed.revision,
    mutation: { kind: "edit", nodeId: "u", content: "修改提问" },
  });
  await owner.close();
  owner = new SessionRepository(root);
  const { entries, attempts, detailBytes } =
    await owner.readSnapshotHistory("session");
  const full = await records();
  expect(detailBytes).toBe(
    full.reduce((sum, item) => sum + snapshotBytes(item), 0)
  );
  expect(attempts).toHaveLength(SNAPSHOT_LIMITS.attempts);
  expect(JSON.stringify(attempts)).not.toContain("private preview");
  expect(attempts[0]).toMatchObject({
    attemptId: "later1",
    messageCount: 1,
    model: "model",
    triggerNodeId: "u",
  });
  expect(await owner.snapshots.readAttempt("session", "later1")).toEqual(
    full[0]
  );
  expect(await owner.snapshots.readAttempt("session", "base")).toBeNull();
  expect(entries).toHaveLength(SNAPSHOT_LIMITS.attempts + 5);
  expect(entries.find((e) => e.attemptId === "changed")).toMatchObject({
    baselineId: "base",
    summary: "记忆变化 1 处：写作约定",
  });
  expect(entries.find((e) => e.attemptId === "retry")).toMatchObject({
    baselineId: "changed",
    summary: "输入相同",
  });
  expect(JSON.stringify(entries)).not.toContain("private preview");
  const saved = (await owner.get("session"))!;
  expect(saved.detail.contextTrajectory).toEqual(entries);
  expect(changed.snapshot).toEqual(saved);
  const copy = JSON.parse(
    await fs.readFile(await owner.materialize("session"), "utf8")
  );
  await owner.importSession({
    session: { ...copy, id: "copy" },
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  expect(await owner.readSnapshotHistory("copy")).toEqual({
    detailBytes: 0,
    entries,
    attempts: [],
  });
  expect(await owner.snapshots.readAttempt("copy", "later1")).toBeNull();
  const resumed = await owner.snapshots.prepare("session");
  expect(await owner.snapshots.reserve("session", "reply", resumed)).toBe(3);
  await owner.snapshots.clear("session");
  await owner.save({
    session: { ...saved.index, ...saved.detail, name: "再次编辑" },
    expectedRevision: saved.index.repositoryRevision!,
    operationId: crypto.randomUUID(),
  });
  expect(await owner.snapshots.readAttempt("session", "later1")).toBeNull();
  expect(await owner.readSnapshotHistory("session")).toEqual({
    detailBytes: 0,
    entries: [],
    attempts: [],
  });
});
