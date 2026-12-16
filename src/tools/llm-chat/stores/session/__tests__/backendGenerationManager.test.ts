// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { computed, effectScope, ref } from "vue";
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "@/shared/chat/session";

const probe = vi.hoisted(() => ({
  list: vi.fn(),
  read: vi.fn(() => new Promise(() => {})),
}));
vi.mock("@/services/backend-chat-generation-client", () => ({
  backendChatGenerationClient: probe,
}));
vi.mock("../../../composables/storage/useChatStorageSeparated", () => ({
  useChatStorageSeparated: () => ({}),
}));
import { createBackendGenerationManager } from "../backendGenerationManager";

it("retains request context usage across missing loop counts and anchors it to the original reply", async () => {
  const scope = effectScope();
  const manager = scope.run(() =>
    createBackendGenerationManager({
      sessionIndexMap: ref(new Map<string, ChatSessionIndex>()),
      sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
      generatingNodes: ref(new Set<string>()),
      waitingGenerationSessions: ref(new Map<string, string>()),
    })
  )!;
  const run = {
    id: "usage-run",
    assistantNodeId: "first-assistant",
    sessionId: "usage-session",
    status: "running",
    revision: 1,
    nodeIds: ["first-assistant"],
    binding: {},
    acceptedAt: 1,
    updatedAt: 1,
  } as unknown as ChatGenerationSnapshot;
  let finishRead!: (value: unknown) => void;
  probe.read.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishRead = resolve;
      })
  );
  probe.list.mockResolvedValue([run]);
  try {
    await manager.attach(run.sessionId);
    const result = (snapshot: ChatGenerationSnapshot, count?: number) => ({
      snapshot,
      events: [],
      hasMore: true,
      contextUsage:
        count === undefined
          ? undefined
          : { input: count, output: 5, breakdown: {} },
    });
    finishRead(result(run, 12000));
    await vi.waitFor(() =>
      expect(manager.contextUsage.get(run.id)).toEqual({
        nodeId: "first-assistant",
        usage: { input: 12000, output: 5, breakdown: {} },
      })
    );
    const next = {
      ...run,
      revision: 2,
      nodeIds: [...run.nodeIds, "tool", "next-assistant"],
    };
    finishRead(result(next));
    await vi.waitFor(() =>
      expect(manager.snapshots.get(run.id)?.revision).toBe(2)
    );
    expect(manager.contextUsage.get(run.id)).toEqual({
      nodeId: "first-assistant",
      usage: { input: 12000, output: 5, breakdown: {} },
    });
    finishRead(result({ ...next, revision: 3 }, 13000));
    await vi.waitFor(() =>
      expect(manager.contextUsage.get(run.id)?.usage.input).toBe(13000)
    );
    finishRead(result({ ...next, revision: 4, status: "completed" }));
    await vi.waitFor(() =>
      expect(manager.contextUsage.has(run.id)).toBe(false)
    );
  } finally {
    manager.stop();
    scope.stop();
    probe.read.mockImplementation(() => new Promise(() => {}));
  }
});

it("keeps reactive session activity through loop node synchronization until the run ends", async () => {
  const scope = effectScope();
  const manager = scope.run(() =>
    createBackendGenerationManager({
      sessionIndexMap: ref(new Map<string, ChatSessionIndex>()),
      sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
      generatingNodes: ref(new Set<string>()),
      waitingGenerationSessions: ref(new Map<string, string>()),
    })
  )!;
  const active = computed(() => manager.isSessionActive("session"));
  const run = {
    id: "run",
    sessionId: "session",
    status: "running",
    revision: 1,
    nodeIds: [],
    binding: {},
    acceptedAt: 1,
    updatedAt: 1,
  } as unknown as ChatGenerationSnapshot;
  try {
    expect(active.value).toBe(false);
    probe.list.mockResolvedValue([run]);
    await manager.scan();
    expect(active.value).toBe(true);
    probe.list.mockResolvedValue([]);
    await manager.scan();
    expect(active.value).toBe(false);
    probe.list.mockResolvedValue([run]);
    await manager.attach("session");
    expect(active.value).toBe(true);
    expect(manager.isSessionActive("other")).toBe(false);
    probe.list.mockResolvedValue([
      { ...run, revision: 2, nodeIds: ["next-assistant"] },
    ]);
    await manager.attach("session");
    expect(active.value).toBe(true);
    probe.list.mockResolvedValue([
      { ...run, revision: 3, status: "completed" },
    ]);
    await manager.attach("session");
    expect(active.value).toBe(false);
    probe.list.mockResolvedValue([
      { ...run, id: "queued", status: "queued", awaitingStart: true },
    ]);
    await manager.attach("session");
    expect(active.value).toBe(false);
  } finally {
    manager.stop();
    scope.stop();
  }
});
