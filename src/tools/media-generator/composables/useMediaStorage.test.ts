// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { createPinia, disposePinia } from "pinia";
import type { Asset } from "@/types/asset-management";
import type { SheetDraft } from "../sheetPresets";
import type {
  GenerationSession,
  GenerationSessionDetail,
  MediaMessage,
  MediaSessionIndexItem,
  MediaTask,
} from "../types";

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  scanFails: false,
  reads: 0,
  sessionReads: [] as string[],
  writes: 0,
  writeFails: false,
  partialWriteFails: false,
}));
vi.mock("@/platform/core/env", () => ({ hasNativeRuntimeMarker: () => true }));
vi.mock("@/utils/appPath", () => ({ getAppConfigDir: async () => "C:/audit" }));
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/platform/native/core", () => ({
  invoke: async (cmd: string, args: { path: string }) =>
    cmd === "path_exists"
      ? disk.files.has(args.path) || !args.path.endsWith(".json")
      : disk.files.get(args.path),
}));
vi.mock("@/platform/native/fs", () => ({
  exists: async (path: string) =>
    disk.files.has(path) || !path.endsWith(".json"),
  mkdir: async () => {},
  readTextFile: async (path: string) => {
    disk.reads++;
    if (path.includes("/sessions/")) disk.sessionReads.push(path);
    if (!disk.files.has(path)) throw Error("missing");
    return disk.files.get(path)!;
  },
  writeTextFile: async (path: string, content: string) => {
    if (disk.writeFails) throw Error("write failed");
    if (disk.partialWriteFails) {
      disk.files.set(path, content.slice(0, 12));
      throw Error("partial write");
    }
    disk.writes++;
    disk.files.set(path, content);
  },
  readDir: async (path: string) => {
    if (disk.scanFails) throw Error("directory temporarily unreadable");
    return [...disk.files.keys()]
      .filter((file) => file.startsWith(path + "/"))
      .map((file) => ({ name: file.slice(path.length + 1) }));
  },
  remove: async (path: string) => {
    disk.files.delete(path);
  },
  rename: async (from: string, to: string) => {
    disk.files.set(to, disk.files.get(from)!);
    disk.files.delete(from);
  },
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/components/common/LlmModelSelector.vue", () => ({ default: {} }));
vi.mock("@/utils/outputTokenLimits", () => ({
  getModelOutputTokenInputMax: () => 8192,
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: {},
  useAssetManager: () => ({}),
}));
vi.mock("./useGalleryPreview", () => ({ useGalleryPreview: () => ({}) }));
vi.mock("./useMediaGenerationManager", () => ({
  useMediaGenerationManager: () => ({}),
}));
vi.mock("./logic/useMediaGenAILogic", () => ({
  useMediaGenAILogic: () => ({}),
}));
import { DEFAULT_MEDIA_GENERATOR_SETTINGS } from "../config";
import { useMediaGenStore } from "../stores/mediaGenStore";
import { useMediaGenPersistence } from "./logic/useMediaGenPersistence";
import { useMediaStorage } from "./useMediaStorage";
import { useSessionManager } from "./useSessionManager";
import {
  useMediaTaskManager,
  MEDIA_TASK_AUTO_CLEAN_DELAY_MS,
} from "./useMediaTaskManager";
import { useMediaTaskHistory } from "./useMediaTaskHistory";
import { useNodeManager } from "./useNodeManager";

beforeEach(() => {
  disk.files.clear();
  disk.scanFails = false;
  disk.reads = disk.writes = 0;
  disk.sessionReads.length = 0;
  disk.writeFails = false;
  disk.partialWriteFails = false;
});
afterEach(() => {
  vi.restoreAllMocks();
});

const sessionPath = (id: string) =>
  `C:/audit/media-generator/sessions/${id}.json`;

it("skips unchanged saves and preserves the previous session after a partial write", async () => {
  const storage = useMediaStorage();
  const session = {
    id: "s1",
    nodes: {},
    inputPrompt: "first",
  } as unknown as GenerationSession;
  await storage.saveSession(session);
  await storage.saveSession(session);
  expect(disk.writes).toBe(1);
  expect(disk.reads).toBe(0);
  const path = "C:/audit/media-generator/sessions/s1.json";
  const previous = disk.files.get(path);
  session.inputPrompt = "second";
  disk.partialWriteFails = true;
  await expect(storage.saveSession(session)).rejects.toThrow("partial write");
  expect(disk.files.get(path)).toBe(previous);
  disk.partialWriteFails = false;
  await storage.saveSession(session);
  expect(disk.writes).toBe(2);
  expect(disk.reads).toBe(0);
  await expect(storage.loadSession(session.id)).resolves.toMatchObject({
    inputPrompt: "second",
  });
});
it("preserves input attachments through lazy load and subsequent persistence", async () => {
  const session = {
    id: "s1",
    nodes: {},
    inputAttachments: [{ id: "asset1" }],
    inputPrompt: "draft",
  };
  disk.files.set(
    "C:/audit/media-generator/sessions/s1.json",
    JSON.stringify(session)
  );
  const storage = useMediaStorage();
  expect((await storage.loadSession("s1"))?.inputAttachments).toHaveLength(1);
  const detail = await storage.loadSessionDetail("s1");
  expect(detail?.inputAttachments).toEqual(session.inputAttachments);
  await storage.persistSession(
    { ...session, ...detail } as unknown as GenerationSession,
    "s1"
  );
  expect((await storage.loadSession("s1"))?.inputAttachments).toEqual(
    session.inputAttachments
  );
});
it("keeps the accepted index visible and unchanged after a failed directory scan", async () => {
  disk.files.set(
    "C:/audit/media-generator/sessions-index.json",
    JSON.stringify({
      version: "1.0.0",
      currentSessionId: "s1",
      sessions: [{ id: "s1", name: "kept" }],
    })
  );
  disk.scanFails = true;
  const before = disk.files.get("C:/audit/media-generator/sessions-index.json");
  expect((await useMediaStorage().loadSessionsIndex()).sessions).toEqual([
    { id: "s1", name: "kept" },
  ]);
  expect(disk.files.get("C:/audit/media-generator/sessions-index.json")).toBe(
    before
  );
});
it("preserves a corrupt index when persisting the next session", async () => {
  const filename = "C:/audit/media-generator/sessions-index.json";
  disk.files.set(filename, "{corrupt original");
  disk.files.set("C:/audit/media-generator/sessions/existing.json", "{}");
  const storage = useMediaStorage();
  await expect(storage.scanSessionDirectory()).resolves.toEqual(["existing"]);
  await expect(
    storage.persistSession(
      { id: "s2", nodes: {} } as unknown as GenerationSession,
      "s2"
    )
  ).rejects.toThrow();
  expect(disk.files.get(filename)).toBe("{corrupt original");
});

it("keeps concurrent session writes and selection changes in order", async () => {
  const storage = useMediaStorage();
  const background = useSessionManager();
  const first = background.createSessionObject("First");
  const second = background.createSessionObject("Second");
  const sessionA = { ...first.index, ...first.detail };
  const sessionB = { ...second.index, ...second.detail };

  await Promise.all([
    storage.persistSession(sessionA, sessionA.id),
    storage.persistSession(sessionB, sessionB.id),
    background.persistSession({ ...sessionA, name: "Renamed" }),
  ]);
  const indexPath = "C:/audit/media-generator/sessions-index.json";
  expect(JSON.parse(disk.files.get(indexPath)!)).toMatchObject({
    currentSessionId: sessionB.id,
    sessions: [
      { id: sessionA.id, name: "Renamed" },
      { id: sessionB.id, name: "Second" },
    ],
  });
  await expect(
    useMediaStorage().loadSession(sessionA.id)
  ).resolves.toMatchObject({
    name: "Renamed",
  });

  // The first writer must see the new hash after the second changes the file.
  await Promise.all([
    storage.updateCurrentSessionId(sessionA.id),
    storage.persistSession(sessionA),
  ]);
  await expect(storage.loadSession(sessionA.id)).resolves.toMatchObject({
    name: "First",
  });
  expect(JSON.parse(disk.files.get(indexPath)!).currentSessionId).toBe(
    sessionA.id
  );

  await background.persistSession(sessionB, null);
  expect(JSON.parse(disk.files.get(indexPath)!).currentSessionId).toBeNull();
});

it("rejects a save queued after deletion and keeps later operations usable", async () => {
  const storage = useMediaStorage();
  const background = useSessionManager();
  const { index, detail } = background.createSessionObject("Delete me");
  const session = { ...index, ...detail };
  await background.persistSession(session, session.id);
  const writing = storage.persistSession({ ...session, inputPrompt: "draft" });
  const deleting = storage.deleteSession(session.id);
  const lateSave = background.persistSession(session, session.id);
  await expect(lateSave).rejects.toThrow("会话已删除");
  await Promise.all([writing, deleting]);
  await expect(storage.scanSessionDirectory()).resolves.toEqual([]);
  const indexPath = "C:/audit/media-generator/sessions-index.json";
  expect(JSON.parse(disk.files.get(indexPath)!)).toMatchObject({
    currentSessionId: null,
    sessions: [],
  });
});

it.each(["startup", "delete"] as const)(
  "opens the first readable session and saves its edits after %s",
  async (entry) => {
    // These cases reopen the session store, leaving the process-wide task pool alone.
    vi.spyOn(useMediaTaskManager(), "init").mockResolvedValue(undefined);
    const storage = useMediaStorage();
    const manager = useSessionManager();
    const sessions = ["Broken", "First readable", "Unread tail"].map((name) =>
      manager.createSessionObject(name)
    );
    const [broken, firstReadable] = sessions;
    // The deleted session starts as current, after the three existing candidates.
    const removed = manager.createSessionObject("Delete me");
    for (const { index, detail } of [...sessions, removed]) {
      await storage.persistSession({
        ...index,
        ...detail,
        inputPrompt: index.name,
      });
    }
    await storage.updateCurrentSessionId(
      entry === "startup" ? broken.index.id : removed.index.id
    );
    const brokenPath = sessionPath(broken.index.id);
    const brokenContent = '{"id":';
    disk.files.set(brokenPath, brokenContent);
    const pinia = createPinia();
    const reopenedPinia = createPinia();
    vi.useFakeTimers();
    try {
      const store = useMediaGenStore(pinia);
      await store.init();
      if (entry === "delete") {
        expect(store.currentSessionId).toBe(removed.index.id);
        disk.sessionReads.length = 0;
        expect(await store.deleteSession(removed.index.id)).toBe(true);
      }
      const id = firstReadable.index.id;
      expect(disk.sessionReads).toEqual([brokenPath, sessionPath(id)]);
      expect(store.currentSessionId).toBe(id);
      expect(store.inputPrompt).toBe("First readable");
      expect(store.rootNodeId).toBe(firstReadable.detail.rootNodeId);

      store.inputPrompt = "Edited after recovery";
      const attachment = { id: "after-recovery" } as Asset;
      store.attachments = [attachment];
      await nextTick();
      await vi.advanceTimersByTimeAsync(1000);

      const reopened = useMediaGenStore(reopenedPinia);
      await reopened.init();
      expect(reopened.currentSessionId).toBe(id);
      expect(reopened.inputPrompt).toBe("Edited after recovery");
      expect(reopened.attachments).toEqual([attachment]);
      expect(reopened.sessions.map((session) => session.id)).toContain(
        broken.index.id
      );
      expect(disk.files.get(brokenPath)).toBe(brokenContent);
    } finally {
      disposePinia(reopenedPinia);
      disposePinia(pinia);
      vi.useRealTimers();
    }
  }
);

it("creates a usable session when the only remaining history is unreadable", async () => {
  vi.spyOn(useMediaTaskManager(), "init").mockResolvedValue(undefined);
  const storage = useMediaStorage();
  const { index, detail } = useSessionManager().createSessionObject("Broken");
  await storage.persistSession({ ...index, ...detail }, index.id);
  const brokenPath = sessionPath(index.id);
  const brokenContent = '{"id":';
  disk.files.set(brokenPath, brokenContent);

  const pinia = createPinia();
  vi.useFakeTimers();
  try {
    const store = useMediaGenStore(pinia);
    await store.init();
    expect(store.isInitialized).toBe(true);
    const first = store.currentSession!.id;
    expect(first).not.toBe(index.id);
    expect(await store.deleteSession(first)).toBe(true);
    const replacement = store.currentSession!.id;
    expect(replacement).not.toBe(first);
    expect(replacement).not.toBe(index.id);
    expect(store.inputPrompt).toBe("");
    expect((await storage.loadSessionsIndex()).currentSessionId).toBe(
      replacement
    );
    expect(disk.files.get(brokenPath)).toBe(brokenContent);
  } finally {
    disposePinia(pinia);
    vi.useRealTimers();
  }
});

it("flushes same-tick draft edits before switching and retries a failed flush", async () => {
  const scope = effectScope();
  const manager = useSessionManager();
  const storage = useMediaStorage();
  const state = {
    sessionIndexMap: ref(new Map<string, MediaSessionIndexItem>()),
    sessionDetailMap: ref(new Map<string, GenerationSessionDetail>()),
    nodes: ref<Record<string, MediaMessage>>({}),
    rootNodeId: ref(""),
    activeLeafId: ref(""),
    currentSessionId: ref<string | null>(null),
    sheetDraft: ref<SheetDraft>(),
    inputPrompt: ref(""),
    inputAttachments: ref<Asset[]>([]),
    currentConfig: ref(manager.normalizeGenerationConfig()),
    settings: ref(DEFAULT_MEDIA_GENERATOR_SETTINGS),
    taskManager: { init: vi.fn(async () => {}), tasks: ref<MediaTask[]>([]) },
  };
  const persistence = scope.run(() => useMediaGenPersistence(state))!;
  vi.useFakeTimers();
  try {
    await persistence.init();
    expect(state.taskManager.init).toHaveBeenCalledOnce();
    const firstId = state.currentSessionId.value!;
    expect((await storage.loadSessionsIndex()).currentSessionId).toBe(firstId);
    const second = manager.createSessionObject("Second");
    await manager.persistSession({ ...second.index, ...second.detail });
    state.sessionIndexMap.value.set(second.index.id, second.index);
    state.sessionDetailMap.value.set(second.index.id, second.detail);

    const attachment = { id: "draft-attachment" } as Asset;
    state.inputPrompt.value = "Save before switching";
    state.inputAttachments.value = [attachment];
    disk.writeFails = true;
    await expect(persistence.flushDraft()).rejects.toThrow("write failed");
    disk.writeFails = false;
    await persistence.flushDraft();
    await expect(storage.loadSession(firstId)).resolves.toMatchObject({
      inputPrompt: "Save before switching",
      inputAttachments: [attachment],
    });

    // Leave A's debounce pending, then restore B's live inputs.
    state.inputPrompt.value = "A's pending draft";
    await nextTick();
    state.currentSessionId.value = second.index.id;
    state.nodes.value = second.detail.nodes;
    state.rootNodeId.value = second.detail.rootNodeId;
    state.activeLeafId.value = second.detail.activeLeafId;
    state.inputPrompt.value = "B's draft";
    state.inputAttachments.value = [];
    await persistence.updateCurrentSessionIdInStorage(second.index.id);
    await vi.advanceTimersByTimeAsync(1000);

    await expect(storage.loadSession(firstId)).resolves.toMatchObject({
      inputPrompt: "A's pending draft",
      inputAttachments: [attachment],
    });
    await expect(storage.loadSession(second.index.id)).resolves.toMatchObject({
      inputPrompt: "B's draft",
    });
    expect((await storage.loadSessionsIndex()).currentSessionId).toBe(
      second.index.id
    );
  } finally {
    scope.stop();
    vi.useRealTimers();
  }
});

it("keeps every result from an unopened legacy session when completed tasks expire together", async () => {
  const storage = useMediaStorage();
  const { index, detail } = useSessionManager().createSessionObject("Archive");
  const session = { ...index, ...detail };
  const nodes = useNodeManager();
  const tasks: MediaTask[] = [];
  for (const prompt of ["sunrise", "sunset"]) {
    const node = nodes.createNode({
      role: "assistant",
      parentId: session.activeLeafId,
      content: "",
      status: "generating",
    });
    const task: MediaTask = {
      id: node.id,
      type: "image",
      status: "pending",
      progress: 0,
      createdAt: 1,
      input: { prompt, profileId: "p", modelId: "m", params: {} },
    };
    node.metadata = { taskId: node.id, isMediaTask: true, taskSnapshot: task };
    nodes.addNodeToSession(session, node);
    tasks.push({
      ...task,
      status: "completed",
      resultAssetIds: [prompt],
      resultAssets: [{ id: prompt } as Asset],
    });
  }
  await storage.persistSession(session, "other");
  await storage.saveTasks(tasks);
  vi.useFakeTimers();
  const pool = useMediaTaskManager();
  try {
    useMediaTaskHistory(pool, () => null);
    await pool.init();
    disk.scanFails = true;
    expect(await pool.removeTask(tasks[0].id)).toBe(false);
    expect(pool.tasks.value).toHaveLength(2);
    disk.scanFails = false;
    pool.configureRuntimeSettings({ autoCleanCompleted: true });
    await vi.advanceTimersByTimeAsync(MEDIA_TASK_AUTO_CLEAN_DELAY_MS);
    await vi.waitFor(() => expect(pool.tasks.value).toHaveLength(0));
    const restored = await storage.loadSession(session.id);
    for (const task of tasks)
      expect(restored?.nodes[task.id]).toMatchObject({
        status: "complete",
        metadata: {
          taskSnapshot: {
            status: "completed",
            resultAssets: task.resultAssets,
          },
        },
      });
    expect((await storage.loadSessionsIndex()).currentSessionId).toBe("other");
  } finally {
    pool.configureRuntimeSettings({ autoCleanCompleted: false });
    vi.useRealTimers();
  }
});
