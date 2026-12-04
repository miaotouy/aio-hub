// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { SessionRepository } from "./repository";
import { createPortableSnapshotRecorder } from "./execution/request-snapshot-recorder";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ChatRequestAttemptSnapshot } from "../../shared/chat/types/requestSnapshot";
let directory: string | undefined, owner: SessionRepository | undefined;
afterEach(async () => {
  await owner?.close();
  owner = undefined;
  if (directory && path.dirname(directory) === os.tmpdir())
    await fs.rm(directory, { recursive: true, force: true });
});
it.each([
  {
    providerType: "vcp",
    isVcpTextChannel: false,
    actualProfileId: "profile",
    expected: true,
  },
  {
    providerType: "openai",
    isVcpTextChannel: true,
    actualProfileId: "profile",
    expected: true,
  },
  {
    providerType: "openai",
    isVcpTextChannel: false,
    actualProfileId: "profile",
    expected: false,
  },
  {
    providerType: "openai",
    isVcpTextChannel: true,
    actualProfileId: "fallback",
    expected: false,
  },
])(
  "captures VCP placeholder locations for the actual channel: %j",
  async ({ providerType, isVcpTextChannel, actualProfileId, expected }) => {
    const save = vi.fn(async (_attempt: ChatRequestAttemptSnapshot) => {});
    const reportError = vi.fn();
    const recorder = createPortableSnapshotRecorder(
      {
        sessionId: "session",
        requestId: "request",
        logicalProfileId: "profile",
        logicalModelId: "model",
        isVcpTextChannel,
        assistantNodeIds: () => [],
        sources: Promise.resolve([]),
        saveTextPreview: false,
        epoch: 0,
      },
      { repository: { save, reserve: () => 1 }, reportError }
    );
    const capture = recorder.capture({
      actualProfileId,
      actualModelId: "model",
      providerType,
    });
    capture.observer.onRequest?.({
      requestId: "wire",
      startedAt: 1,
      request: {
        method: "POST",
        url: "https://example.test",
        headers: {},
        streaming: false,
        body: {
          kind: "json",
          value: {
            messages: [{ role: "system", content: "{{TarSysPrompt}}" }],
          },
        },
      },
    });
    capture.complete({ content: "answer" });
    await recorder.flush();
    expect(reportError).not.toHaveBeenCalled();
    const part = save.mock.calls[0]?.[0]?.messages[0].parts[0];
    expect(part?.vcpPlaceholders).toEqual(
      expected ? ["{{TarSysPrompt}}"] : undefined
    );
    expect(part?.textPreview).toBeUndefined();
  }
);
it("persists backend request capture across repository restart and rejects completion after session deletion", async () => {
  directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "aio-response-snapshots-")
  );
  owner = new SessionRepository(directory);
  const session: SessionDocument = {
    id: "session",
    name: "Snapshot session",
    messageCount: 0,
    createdAt: "2026-11-07",
    updatedAt: "2026-11-07",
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
  };
  await owner.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    session,
  });
  const snapshots = {
    prepare: (id: string) => owner!.snapshots.prepare(id),
    reserve: (id: string, requestId: string, epoch: string | number) =>
      owner!.snapshots.reserve(id, requestId, epoch),
    save: (
      attempt: Parameters<SessionRepository["snapshots"]["save"]>[0],
      epoch: string | number
    ) => owner!.snapshots.save(attempt, epoch),
  };
  const errors: unknown[] = [];
  const recorder = createPortableSnapshotRecorder(
    {
      sessionId: "session",
      requestId: "request",
      logicalProfileId: "profile",
      logicalModelId: "model",
      assistantNodeIds: () => ["answer"],
      sources: Promise.resolve([]),
      presetConditionSkips: [
        {
          id: "token=synthetic-example " + "字".repeat(100),
          name: "Bearer synthetic-example " + "字".repeat(100),
          index: 0,
          condition: "native_only",
        },
      ],
      saveTextPreview: false,
      epoch: await snapshots.prepare("session"),
    },
    { repository: snapshots, reportError: (error) => errors.push(error) }
  );
  const capture = recorder.capture({
    actualProfileId: "actual-profile",
    actualModelId: "actual-model",
    providerType: "openai",
    adapterId: "openai-chat",
  });
  const event = {
    requestId: "wire",
    startedAt: 1,
    request: {
      method: "POST" as const,
      url: "https://example.test",
      headers: {},
      streaming: true,
      body: {
        kind: "json" as const,
        value: { messages: [{ role: "user", content: "question" }] },
      },
    },
  };
  capture.observer.onRequest?.(event);
  capture.observer.onUsage?.({
    requestId: "wire",
    usage: {
      promptTokens: 4,
      completionTokens: 2,
      totalTokens: 6,
      providerUsageStatus: "partial",
    },
  });
  capture.error(new Error("stream interrupted"));
  await recorder.flush();
  expect(errors).toEqual([]);
  await owner.close();
  owner = new SessionRepository(directory);
  const persisted = await owner.readSnapshots("session");
  expect(persisted?.attempts).toEqual([
    expect.objectContaining({
      requestId: "request",
      assistantNodeIds: ["answer"],
      status: "error",
      providerUsage: expect.objectContaining({ totalTokens: 6 }),
      presetConditionSkips: [
        {
          id: "token=[已隐藏] " + "字".repeat(60),
          name: "[凭据] " + "字".repeat(50),
          index: 0,
          condition: "native_only",
        },
      ],
      route: expect.objectContaining({
        logicalProfileId: "profile",
        actualModelId: "actual-model",
      }),
    }),
  ]);
  capture.observer.onRequest?.({ ...event, startedAt: 2 });
  const saved = await owner.get("session");
  await owner.delete({
    id: "session",
    operationId: crypto.randomUUID(),
    expectedRevision: saved!.detail!.repositoryRevision!,
  });
  capture.complete({ content: "late response" });
  await recorder.flush();
  expect(errors).toEqual([
    expect.objectContaining({ code: "SESSION_NOT_FOUND" }),
  ]);
  expect(await owner.readSnapshots("session")).toBeNull();
});
