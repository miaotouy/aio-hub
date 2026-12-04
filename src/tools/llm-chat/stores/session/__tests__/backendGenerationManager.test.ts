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
