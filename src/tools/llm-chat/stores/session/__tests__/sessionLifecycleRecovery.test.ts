import {
  textMessageParts,
  sessionContent,
} from "../../../../../shared/chat/content";
import { runtimeDraft } from "../../../composables/storage/runtimeSessionView";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import type { ChatMessageNode } from "../../../../../shared/chat/types/message";
import type {
  ChatSessionDetail,
  ChatSessionDraft,
  ChatSessionIndex,
} from "../../../../../shared/chat/session";

const { agentStore, userProfileStore, inputManager, sessionManager, storage } =
  vi.hoisted(() => ({
    agentStore: {
      loadAgents: vi.fn(),
      loadAgentDetails: vi.fn(),
    },
    userProfileStore: {
      loadProfiles: vi.fn(),
      getEffectiveProfile: vi.fn(),
    },
    inputManager: {
      clearDraft: vi.fn(),
      clearAllDrafts: vi.fn(),
    },
    sessionManager: {
      createSession: vi.fn(),
      loadSessionsIndex: vi.fn(),
      updateMessageCount: vi.fn(),
      persistSession: vi.fn(),
      persistSessions: vi.fn(),
      deleteSession: vi.fn(),
      updateCurrentSessionId: vi.fn(),
    },
    storage: {
      loadSession: vi.fn(),
      saveSessionIndex: vi.fn(),
      saveSession: vi.fn(),
      persistSession: vi.fn(),
      reconcileIndexIncrementally: vi.fn(),
      getRecoveryState: vi.fn(() => ({ status: "ready" })),
    },
  }));

vi.mock("../../../composables/session/useSessionManager", () => ({
  isSessionVolatile: vi.fn(() => false),
  markSessionPersistent: vi.fn(),
  markSessionVolatile: vi.fn(),
  useSessionManager: () => sessionManager,
}));
vi.mock("../../../composables/input/useChatInputManager", () => ({
  useChatInputManager: () => inputManager,
}));
vi.mock("../../../composables/storage/useChatStorageSeparated", () => ({
  useChatStorageSeparated: () => storage,
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => agentStore,
}));
vi.mock("../../userProfileStore", () => ({
  useUserProfileStore: () => userProfileStore,
}));
vi.mock("@/tools/recall/services/api", () => ({
  clearRetrievalCache: vi.fn(),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import { createSessionLifecycleManager } from "../sessionLifecycleManager";
import { MacroRegistry } from "../../../macro-engine/MacroRegistry";
import { registerCoreMacros } from "../../../../../backend/chat/macro-engine/macros/core";
import {
  loadNewSessionDraft,
  saveNewSessionDraft,
} from "../../../composables/storage/useNewSessionDraftStorage";

function index(id: string): ChatSessionIndex {
  return {
    id,
    name: id,
    messageCount: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function node(
  id: string,
  content: string,
  status: ChatMessageNode["status"] = "generating"
): ChatMessageNode {
  return {
    id,
    parentId: null,
    childrenIds: [],
    role: "assistant",
    content: textMessageParts(content),
    status,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function detail(id: string): ChatSessionDetail {
  const completed = node(`${id}-completed`, "已有正文");
  const interrupted = node(`${id}-interrupted`, "");
  const interruptedWaiting = node(`${id}-interrupted-waiting`, "", "waiting");
  return {
    id,
    nodes: {
      [completed.id]: completed,
      [interrupted.id]: interrupted,
      [interruptedWaiting.id]: interruptedWaiting,
    },
    rootNodeId: completed.id,
    activeLeafId: interrupted.id,
    updatedAt: "2026-01-01T00:00:00.000Z",
    history: [],
    historyIndex: -1,
  };
}

function fullSession(id: string) {
  return { index: index(id), detail: detail(id) };
}

function lifecycleFor(
  state: Parameters<typeof createSessionLifecycleManager>[0],
  generating = false,
  owned?: Set<string>
) {
  return createSessionLifecycleManager(state, {
    runtime: {
      clearSessionRuntime: vi.fn(),
      isSessionGenerating: () => generating,
    } as any,
    history: { clearHistory: vi.fn(), cleanupSession: vi.fn() } as any,
    executeOrProxy: async (_action, _params, localFn) => await localFn(),
    ...(owned ? { restoreBackendGenerations: async () => owned } : {}),
    fillMissingTokenMetadata: vi.fn(),
    getActivePath: vi.fn(() => []),
  });
}

describe("sessionLifecycleManager 重启恢复", () => {
  it.each(["startup", "switch"])(
    "loads a legacy snapshot without introducing an edit (%s)",
    async (mode) => {
      const loaded = fullSession("legacy");
      loaded.index.repositoryRevision = loaded.detail.repositoryRevision = 7;
      loaded.index.name = "Latest title";
      Object.assign(loaded.detail, { legacyExtension: { value: "preserved" } });
      for (const node of Object.values(loaded.detail.nodes))
        node.status = "complete";
      const state = {
        sessionIndexMap: ref(
          new Map([
            [
              "legacy",
              { ...index("legacy"), repositoryRevision: 6, isFavorite: true },
            ],
          ])
        ),
        sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
        currentSessionId: ref<string | null>(null),
        favoriteFolders: ref([]),
        sessionRecovery: ref({ status: "ready" } as any),
      };
      const staleIndex = state.sessionIndexMap.value.get("legacy")!;
      sessionManager.loadSessionsIndex.mockResolvedValue({
        sessions: [staleIndex],
        currentSessionId: "legacy",
        favoriteFolders: [],
        recoveryState: { status: "ready" },
      });
      storage.loadSession.mockResolvedValue(loaded);
      const lifecycle = lifecycleFor(state);
      if (mode === "startup") await lifecycle.loadSessions();
      else await lifecycle.switchSession("legacy");
      const currentIndex = state.sessionIndexMap.value.get("legacy")!;
      const currentDetail = state.sessionDetailMap.value.get("legacy")!;
      expect(currentIndex).toBe(staleIndex);
      expect(currentIndex.repositoryRevision).toBe(7);
      expect(runtimeDraft(currentIndex, currentDetail)).toEqual(
        sessionContent(structuredClone({ ...loaded.index, ...loaded.detail }))
      );
      expect(sessionManager.persistSession).not.toHaveBeenCalled();
    }
  );

  beforeEach(async () => {
    await saveNewSessionDraft(null);
    vi.clearAllMocks();
    agentStore.loadAgents.mockResolvedValue(undefined);
    agentStore.loadAgentDetails.mockReset().mockResolvedValue(null);
    userProfileStore.loadProfiles.mockResolvedValue(undefined);
    userProfileStore.getEffectiveProfile.mockReturnValue(null);
    sessionManager.updateCurrentSessionId.mockResolvedValue(undefined);
    storage.loadSession.mockReset();
    storage.saveSession.mockResolvedValue(undefined);
    storage.persistSession.mockResolvedValue(undefined);
    storage.reconcileIndexIncrementally.mockResolvedValue(undefined);
    sessionManager.updateMessageCount.mockImplementation(
      (
        sessionId: string,
        nodes: Record<string, ChatMessageNode>,
        indexes: Map<string, ChatSessionIndex>
      ) => {
        const item = indexes.get(sessionId);
        if (item) item.messageCount = Object.keys(nodes).length;
      }
    );
  });

  // 重载须读取目标文件，保留选择与收藏，并在失败或并发编辑时保护当前数据。
  function reloadState() {
    return {
      sessionIndexMap: ref(
        new Map([
          [
            "target",
            {
              ...index("target"),
              isFavorite: true,
              favoriteFolderId: "folder",
            },
          ],
        ])
      ),
      sessionDetailMap: ref(new Map([["target", detail("target")]])),
      currentSessionId: ref<string | null>("other"),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
  }

  it("从文件替换缓存会话并保留选择与收藏，正文保持只读", async () => {
    const state = reloadState();
    const loaded = fullSession("target");
    loaded.index.name = "external title";
    loaded.detail.nodes["target-completed"].content =
      textMessageParts("external content");
    storage.loadSession.mockResolvedValue(loaded);
    await lifecycleFor(state).reloadSession("target");
    expect(storage.loadSession).toHaveBeenCalledExactlyOnceWith("target", true);
    expect(
      state.sessionDetailMap.value.get("target")?.nodes["target-completed"]
        .content
    ).toMatchObject([{ type: "text", text: "external content" }]);
    expect(state.sessionIndexMap.value.get("target")).toMatchObject({
      name: "external title",
      isFavorite: true,
      favoriteFolderId: "folder",
    });
    expect(state.currentSessionId.value).toBe("other");
    expect(storage.saveSessionIndex).toHaveBeenCalledOnce();
    expect(sessionManager.persistSession).not.toHaveBeenCalled();
  });

  it("读取失败时保留原会话", async () => {
    const state = reloadState();
    const before = JSON.stringify(state.sessionDetailMap.value.get("target"));
    storage.loadSession.mockResolvedValue(null);
    await expect(lifecycleFor(state).reloadSession("target")).rejects.toThrow(
      "读取会话文件失败"
    );
    expect(JSON.stringify(state.sessionDetailMap.value.get("target"))).toBe(
      before
    );
    expect(storage.saveSessionIndex).not.toHaveBeenCalled();
  });

  it("生成期间拒绝重载", async () => {
    const state = reloadState();
    await expect(
      lifecycleFor(state, true).reloadSession("target")
    ).rejects.toThrow("请先停止");
    expect(storage.loadSession).not.toHaveBeenCalled();
  });

  it("读取期间发生本地编辑时保留新编辑", async () => {
    const state = reloadState();
    let finish!: (value: ReturnType<typeof fullSession>) => void;
    storage.loadSession.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const promise = lifecycleFor(state).reloadSession("target");
    const rejected = expect(promise).rejects.toThrow("会话发生了变化");
    await vi.waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
    state.sessionDetailMap.value.get("target")!.nodes[
      "target-completed"
    ].content = textMessageParts("local edit");
    finish(fullSession("target"));
    await rejected;
    expect(
      state.sessionDetailMap.value.get("target")?.nodes["target-completed"]
        .content
    ).toMatchObject([{ type: "text", text: "local edit" }]);
    expect(storage.saveSessionIndex).not.toHaveBeenCalled();
  });

  it.each([
    ["switch", "active"],
    ["switch", "unavailable"],
    ["startup", "active"],
    ["startup", "unavailable"],
  ])(
    "resolves backend ownership before repairing a loaded session (%s, %s)",
    async (entry, mode) => {
      const loaded = fullSession("backend");
      storage.loadSession.mockResolvedValue(loaded);
      const state = {
        sessionIndexMap: ref(new Map([["backend", loaded.index]])),
        sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
        currentSessionId: ref<string | null>("backend"),
        favoriteFolders: ref([]),
        sessionRecovery: ref({ status: "ready" } as any),
      };
      const lifecycle = createSessionLifecycleManager(state, {
        runtime: {
          clearSessionRuntime: vi.fn(),
          isSessionGenerating: () => false,
        } as any,
        history: { clearHistory: vi.fn(), cleanupSession: vi.fn() } as any,
        executeOrProxy: async (_action, _params, localFn) => await localFn(),
        fillMissingTokenMetadata: vi.fn(),
        getActivePath: vi.fn(() => []),
        restoreBackendGenerations: async (id) => {
          expect(state.sessionDetailMap.value.has(id)).toBe(true);
          if (mode === "unavailable") throw Error("Worker reconnecting");
          return new Set(Object.keys(loaded.detail.nodes));
        },
      });
      sessionManager.loadSessionsIndex.mockResolvedValue({
        sessions: [loaded.index],
        currentSessionId: "backend",
        favoriteFolders: [],
        recoveryState: { status: "ready" },
      });
      const loading =
        entry === "startup"
          ? lifecycle.loadSessions()
          : lifecycle.ensureSessionDetail("backend");
      if (mode === "unavailable")
        await expect(loading).rejects.toThrow("Worker reconnecting");
      else await loading;
      expect(
        state.sessionDetailMap.value.get("backend")!.nodes[
          "backend-interrupted"
        ].status
      ).toBe("generating");
      expect(
        state.sessionDetailMap.value.get("backend")!.nodes[
          "backend-interrupted-waiting"
        ].status
      ).toBe("waiting");
      expect(sessionManager.persistSession).not.toHaveBeenCalled();
    }
  );

  it("启动加载当前会话时修复并持久化残留 generating 节点", async () => {
    sessionManager.loadSessionsIndex.mockResolvedValue({
      sessions: [index("current"), index("other")],
      currentSessionId: "current",
      favoriteFolders: [],
      recoveryState: { status: "ready" },
    });
    storage.loadSession.mockImplementation(async (id: string) =>
      id === "current" ? fullSession(id) : null
    );

    const state = {
      sessionIndexMap: ref(new Map<string, ChatSessionIndex>()),
      sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
      currentSessionId: ref<string | null>(null),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "idle" } as any),
    };
    const lifecycle = createSessionLifecycleManager(state, {
      runtime: {
        clearSessionRuntime: vi.fn(),
        isSessionGenerating: () => false,
      } as any,
      history: { clearHistory: vi.fn(), cleanupSession: vi.fn() } as any,
      executeOrProxy: async (_action, _params, localFn) => await localFn(),
      fillMissingTokenMetadata: vi.fn(),
      getActivePath: vi.fn(() => []),
    });

    await lifecycle.loadSessions();

    const loaded = state.sessionDetailMap.value.get("current")!;
    expect(loaded.nodes["current-completed"].status).toBe("complete");
    expect(loaded.nodes["current-interrupted"].status).toBe("error");
    expect(loaded.nodes["current-interrupted"].metadata?.error).toBe(
      "生成意外中断"
    );
    expect(loaded.nodes["current-interrupted-waiting"].status).toBe("error");
    expect(loaded.nodes["current-interrupted-waiting"].metadata?.error).toBe(
      "生成意外中断"
    );
    expect(loaded.updatedAt).not.toBe("2026-01-01T00:00:00.000Z");
    expect(state.sessionIndexMap.value.get("current")?.messageCount).toBe(3);
    expect(sessionManager.persistSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "current" }),
      loaded,
      "current"
    );
  });

  it("按需加载其他会话时执行同一恢复逻辑", async () => {
    const otherIndex = index("other");
    const state = {
      sessionIndexMap: ref(new Map([["other", otherIndex]])),
      sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
      currentSessionId: ref<string | null>("current"),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
    storage.loadSession.mockResolvedValue(fullSession("other"));
    const lifecycle = createSessionLifecycleManager(state, {
      runtime: {
        clearSessionRuntime: vi.fn(),
        isSessionGenerating: () => false,
      } as any,
      history: { clearHistory: vi.fn(), cleanupSession: vi.fn() } as any,
      executeOrProxy: async (_action, _params, localFn) => await localFn(),
      fillMissingTokenMetadata: vi.fn(),
      getActivePath: vi.fn(() => []),
    });

    await lifecycle.switchSession("other");

    const loaded = state.sessionDetailMap.value.get("other")!;
    expect(loaded.nodes["other-completed"].status).toBe("complete");
    expect(loaded.nodes["other-interrupted"].status).toBe("error");
    expect(sessionManager.persistSession).toHaveBeenCalled();
    expect(state.currentSessionId.value).toBe("other");
  });

  it("等待当前会话选择落盘，避免重启恢复到旧会话", async () => {
    const state = {
      sessionIndexMap: ref(
        new Map([
          ["old", index("old")],
          ["latest", index("latest")],
        ])
      ),
      sessionDetailMap: ref(
        new Map<string, ChatSessionDetail>([
          ["old", fullSession("old").detail],
          ["latest", fullSession("latest").detail],
        ])
      ),
      currentSessionId: ref<string | null>("old"),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
    let resolvePersist!: () => void;
    sessionManager.updateCurrentSessionId.mockImplementation(
      () => new Promise<void>((resolve) => (resolvePersist = resolve))
    );
    const lifecycle = createSessionLifecycleManager(state, {
      runtime: {
        clearSessionRuntime: vi.fn(),
        isSessionGenerating: () => false,
      } as any,
      history: { clearHistory: vi.fn(), cleanupSession: vi.fn() } as any,
      executeOrProxy: async (_action, _params, localFn) => await localFn(),
      fillMissingTokenMetadata: vi.fn(),
      getActivePath: vi.fn(() => []),
    });

    const switchPromise = lifecycle.switchSession("latest");
    await vi.waitFor(() =>
      expect(sessionManager.updateCurrentSessionId).toHaveBeenCalledWith(
        "latest"
      )
    );
    expect(state.currentSessionId.value).toBe("latest");
    let settled = false;
    void switchPromise.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);

    resolvePersist();
    await switchPromise;
    expect(settled).toBe(true);
  });

  it("删除最后一个当前会话时清除持久化的当前会话 ID", async () => {
    const state = {
      sessionIndexMap: ref(new Map([["only", index("only")]])),
      sessionDetailMap: ref(
        new Map<string, ChatSessionDetail>([
          ["only", fullSession("only").detail],
        ])
      ),
      currentSessionId: ref<string | null>("only"),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
    sessionManager.deleteSession.mockResolvedValue({
      newCurrentSessionId: null,
    });

    const lifecycle = createSessionLifecycleManager(state, {
      runtime: {
        clearSessionRuntime: vi.fn(),
        isSessionGenerating: () => false,
      } as any,
      history: { clearHistory: vi.fn(), cleanupSession: vi.fn() } as any,
      executeOrProxy: async (_action, _params, localFn) => await localFn(),
      fillMissingTokenMetadata: vi.fn(),
      getActivePath: vi.fn(() => []),
    });

    await lifecycle.deleteSession("only");

    expect(state.currentSessionId.value).toBeNull();
    expect(sessionManager.updateCurrentSessionId).toHaveBeenCalledWith(null);
  });

  it("忽略较慢的旧切换请求，保留最后一次选择", async () => {
    const state = {
      sessionIndexMap: ref(
        new Map([
          ["first", index("first")],
          ["second", index("second")],
        ])
      ),
      sessionDetailMap: ref(
        new Map<string, ChatSessionDetail>([
          ["second", fullSession("second").detail],
        ])
      ),
      currentSessionId: ref<string | null>(null),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
    let resolveFirst!: (value: ReturnType<typeof fullSession>) => void;
    storage.loadSession.mockImplementation(
      (id: string) =>
        new Promise((resolve) => {
          if (id === "first") resolveFirst = resolve;
        })
    );
    const lifecycle = createSessionLifecycleManager(state, {
      runtime: {
        clearSessionRuntime: vi.fn(),
        isSessionGenerating: () => false,
      } as any,
      history: { clearHistory: vi.fn(), cleanupSession: vi.fn() } as any,
      executeOrProxy: async (_action, _params, localFn) => await localFn(),
      fillMissingTokenMetadata: vi.fn(),
      getActivePath: vi.fn(() => []),
    });

    const firstSwitch = lifecycle.switchSession("first");
    const secondSwitch = lifecycle.switchSession("second");
    await vi.waitFor(() => expect(resolveFirst).toBeDefined());
    await secondSwitch;
    resolveFirst(fullSession("first"));
    await firstSwitch;

    expect(state.currentSessionId.value).toBe("second");
    expect(sessionManager.updateCurrentSessionId).toHaveBeenCalledWith(
      "second"
    );
    expect(sessionManager.updateCurrentSessionId).not.toHaveBeenCalledWith(
      "first"
    );
  });
  it("首条消息发送前只创建内存草稿，提升时才提交当前会话", async () => {
    const draftIndex = index("draft");
    const draftDetail = detail("draft");
    sessionManager.createSession.mockResolvedValue({
      index: draftIndex,
      detail: draftDetail,
      sessionId: "draft",
    });

    const state = {
      sessionIndexMap: ref(new Map<string, ChatSessionIndex>()),
      sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
      newSessionDraft: ref<ChatSessionDraft | null>(null),
      currentSessionId: ref<string | null>(null),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
    const lifecycle = createSessionLifecycleManager(state, {
      runtime: {
        clearSessionRuntime: vi.fn(),
        isSessionGenerating: () => false,
      } as any,
      history: { clearHistory: vi.fn(), cleanupSession: vi.fn() } as any,
      executeOrProxy: async (_action, _params, localFn) => await localFn(),
      fillMissingTokenMetadata: vi.fn(),
      getActivePath: vi.fn(() => []),
    });

    await lifecycle.beginNewSession("agent-1");

    expect(state.newSessionDraft.value?.index.id).toBe("draft");
    expect(state.currentSessionId.value).toBe("draft");
    expect(sessionManager.persistSession).not.toHaveBeenCalled();
    expect(sessionManager.updateCurrentSessionId).toHaveBeenCalledWith(null);

    await lifecycle.materializeNewSession();

    expect(state.newSessionDraft.value).toBeNull();
    expect(storage.persistSession).toHaveBeenCalledWith(
      draftIndex,
      draftDetail
    );
    expect(sessionManager.updateCurrentSessionId).toHaveBeenCalledWith("draft");
    expect(storage.persistSession.mock.invocationCallOrder[0]).toBeLessThan(
      sessionManager.updateCurrentSessionId.mock.invocationCallOrder[1]
    );
  });
  it("从历史进入新会话后，重载恢复草稿身份、参数和角色默认开场", async () => {
    registerCoreMacros(MacroRegistry.getInstance());
    let agentsReady = false;
    let profilesReady = false;
    agentStore.loadAgents.mockImplementationOnce(async () => {
      await Promise.resolve();
      agentsReady = true;
    });
    userProfileStore.loadProfiles.mockImplementationOnce(async () => {
      await Promise.resolve();
      profilesReady = true;
    });
    userProfileStore.getEffectiveProfile.mockImplementationOnce(() =>
      profilesReady ? { id: "user-1", name: "小明" } : null
    );
    const agent = {
      id: "agent-1",
      name: "角色",
      userProfileId: "user-1",
      defaultGreetingId: "greeting-2",
      greetings: [
        { id: "greeting-1", role: "assistant", content: "你好" },
        {
          id: "greeting-2",
          role: "assistant",
          content: "{{user}}，我是{{char}}",
        },
      ],
    };
    agentStore.loadAgentDetails.mockImplementationOnce(async () =>
      agentsReady ? agent : null
    );
    let persistedId: string | null = "old";
    sessionManager.updateCurrentSessionId.mockImplementation(async (id) => {
      persistedId = id;
    });
    const draft = fullSession("draft");
    draft.index.name = "未发送的会话";
    draft.index.displayAgentId = "agent-1";
    draft.detail.parameterOverrides = { temperature: 0.3 };
    sessionManager.createSession.mockResolvedValue({
      ...draft,
      sessionId: "draft",
    });
    const state = {
      sessionIndexMap: ref(new Map([["old", index("old")]])),
      sessionDetailMap: ref(new Map([["old", detail("old")]])),
      newSessionDraft: ref<ChatSessionDraft | null>(null),
      currentSessionId: ref<string | null>("old"),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
    await lifecycleFor(state).beginNewSession("agent-1");
    expect(persistedId).toBeNull();

    sessionManager.loadSessionsIndex.mockResolvedValue({
      sessions: [index("old")],
      currentSessionId: persistedId,
      favoriteFolders: [],
      recoveryState: { status: "ready" },
    });
    const reloaded = {
      ...state,
      sessionIndexMap: ref(new Map<string, ChatSessionIndex>()),
      sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
      newSessionDraft: ref<ChatSessionDraft | null>(null),
      currentSessionId: ref<string | null>(null),
    };
    await lifecycleFor(reloaded).loadSessions();
    expect(reloaded.currentSessionId.value).toBe("draft");
    expect([...reloaded.sessionIndexMap.value.keys()]).toEqual([
      "old",
      "draft",
    ]);
    expect(reloaded.newSessionDraft.value?.index).toMatchObject({
      id: "draft",
      name: "未发送的会话",
      displayAgentId: "agent-1",
    });
    expect(reloaded.newSessionDraft.value?.detail.parameterOverrides).toEqual({
      temperature: 0.3,
    });
    const restoredDetail = reloaded.newSessionDraft.value!.detail;
    const root = restoredDetail.nodes[restoredDetail.rootNodeId];
    expect(
      root.childrenIds.map((id) => restoredDetail.nodes[id].content[0]?.text)
    ).toEqual(["你好", "小明，我是角色"]);
    expect(restoredDetail.nodes[restoredDetail.activeLeafId]).toMatchObject({
      content: textMessageParts("小明，我是角色"),
      metadata: { isGreeting: true, greetingLive: true, agentId: "agent-1" },
    });
    expect(root.lastSelectedChildId).toBe(restoredDetail.activeLeafId);
    expect(reloaded.newSessionDraft.value?.index.messageCount).toBe(0);
    expect(reloaded.sessionDetailMap.value.size).toBe(1);
    expect(storage.loadSession).not.toHaveBeenCalled();

    // 同一运行期重新加载索引时，保留主人已选的开场和现有节点。
    const selectedId = root.childrenIds[0];
    restoredDetail.activeLeafId = selectedId;
    root.lastSelectedChildId = selectedId;
    await lifecycleFor(reloaded).loadSessions();
    expect(reloaded.newSessionDraft.value?.detail).toBe(restoredDetail);
    expect(restoredDetail.activeLeafId).toBe(selectedId);
    expect(root.childrenIds).toHaveLength(2);
  });

  it("在历史会话中刷新保留待发草稿，首次发送沿用草稿 ID 并清理恢复记录", async () => {
    const draft = fullSession("pending");
    await saveNewSessionDraft(draft);
    sessionManager.loadSessionsIndex.mockResolvedValue({
      sessions: [index("history")],
      currentSessionId: "history",
      favoriteFolders: [],
      recoveryState: { status: "ready" },
    });
    storage.loadSession.mockResolvedValue(fullSession("history"));
    const state = {
      sessionIndexMap: ref(new Map<string, ChatSessionIndex>()),
      sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
      newSessionDraft: ref<ChatSessionDraft | null>(null),
      currentSessionId: ref<string | null>(null),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
    const lifecycle = lifecycleFor(state);
    await lifecycle.loadSessions();
    expect(state.currentSessionId.value).toBe("history");
    expect(state.newSessionDraft.value?.index.id).toBe("pending");
    await lifecycle.switchSession("pending");
    expect(state.currentSessionId.value).toBe("pending");
    expect(await lifecycle.materializeNewSession()).toBe("pending");
    expect(state.newSessionDraft.value).toBeNull();
    expect(await loadNewSessionDraft()).toBeNull();
    expect(sessionManager.updateCurrentSessionId).toHaveBeenLastCalledWith(
      "pending"
    );
  });

  it("首次发送已写入正式索引时，重启清理残留草稿记录并加载正式消息", async () => {
    await saveNewSessionDraft(fullSession("promoted"));
    sessionManager.loadSessionsIndex.mockResolvedValue({
      sessions: [index("promoted")],
      currentSessionId: null,
      favoriteFolders: [],
      recoveryState: { status: "ready" },
    });
    storage.loadSession.mockResolvedValue(fullSession("promoted"));
    const state = {
      sessionIndexMap: ref(new Map<string, ChatSessionIndex>()),
      sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
      newSessionDraft: ref<ChatSessionDraft | null>(null),
      currentSessionId: ref<string | null>(null),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
    await lifecycleFor(state).loadSessions();
    expect(state.currentSessionId.value).toBe("promoted");
    expect(state.newSessionDraft.value).toBeNull();
    expect(
      state.sessionDetailMap.value.get("promoted")?.nodes["promoted-completed"]
        .content
    ).toMatchObject([{ type: "text", text: "已有正文" }]);
    expect(await loadNewSessionDraft()).toBeNull();
  });

  it("从历史切回已有草稿时持久化空选择，选择历史时持久化历史 ID", async () => {
    const draft = fullSession("draft");
    const state = {
      sessionIndexMap: ref(
        new Map([
          ["old", index("old")],
          ["draft", draft.index],
        ])
      ),
      sessionDetailMap: ref(
        new Map([
          ["old", detail("old")],
          ["draft", draft.detail],
        ])
      ),
      newSessionDraft: ref<ChatSessionDraft | null>(draft),
      currentSessionId: ref<string | null>("old"),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
    const lifecycle = lifecycleFor(state);
    await lifecycle.switchSession("draft");
    expect(state.currentSessionId.value).toBe("draft");
    expect(sessionManager.updateCurrentSessionId).toHaveBeenLastCalledWith(
      null
    );

    await lifecycle.switchSession("old");
    expect(sessionManager.updateCurrentSessionId).toHaveBeenLastCalledWith(
      "old"
    );
    await lifecycle.beginNewSession("");
    expect(state.currentSessionId.value).toBe("draft");
    expect(sessionManager.updateCurrentSessionId).toHaveBeenLastCalledWith(
      null
    );
  });

  it("进入新会话后忽略尚未完成的历史会话切换", async () => {
    let resolveOld!: (value: ReturnType<typeof fullSession>) => void;
    storage.loadSession.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        })
    );
    sessionManager.createSession.mockResolvedValue({
      ...fullSession("draft"),
      sessionId: "draft",
    });
    const state = {
      sessionIndexMap: ref(new Map([["old", index("old")]])),
      sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
      newSessionDraft: ref<ChatSessionDraft | null>(null),
      currentSessionId: ref<string | null>(null),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
    const lifecycle = lifecycleFor(state);
    const switching = lifecycle.switchSession("old");
    await vi.waitFor(() => expect(resolveOld).toBeDefined());
    await lifecycle.beginNewSession("agent-1");
    resolveOld(fullSession("old"));
    await switching;

    expect(state.currentSessionId.value).toBe("draft");
    expect(sessionManager.updateCurrentSessionId).toHaveBeenCalledTimes(1);
    expect(sessionManager.updateCurrentSessionId).toHaveBeenLastCalledWith(
      null
    );
  });
  it("opens a backend-created session absent from the local catalog while retaining generation ownership", async () => {
    const loaded = fullSession("backend-child");
    loaded.detail.history = [{ id: "existing" } as any];
    storage.loadSession.mockResolvedValue(loaded);
    const state = {
      sessionIndexMap: ref(new Map<string, ChatSessionIndex>()),
      sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
      newSessionDraft: ref<ChatSessionDraft | null>(null),
      currentSessionId: ref<string | null>("parent"),
      favoriteFolders: ref([]),
      sessionRecovery: ref({ status: "ready" } as any),
    };
    const owned = new Set(Object.keys(loaded.detail.nodes));
    await lifecycleFor(state, true, owned).switchSession("backend-child");
    expect(state.currentSessionId.value).toBe("backend-child");
    expect(state.sessionIndexMap.value.has("backend-child")).toBe(true);
    expect(
      state.sessionDetailMap.value.get("backend-child")!.nodes[
        "backend-child-interrupted"
      ].status
    ).toBe("generating");
    expect(sessionManager.persistSession).not.toHaveBeenCalled();
    expect(sessionManager.updateCurrentSessionId).toHaveBeenCalledWith(
      "backend-child"
    );
  });
});
