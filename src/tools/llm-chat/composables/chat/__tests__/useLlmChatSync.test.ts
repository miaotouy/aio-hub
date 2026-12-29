import { afterEach, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, reactive, ref, nextTick } from "vue";

const mock = vi.hoisted(() => ({
  store: null as any,
  downstream: null as any,
  send: vi.fn(),
  initial: vi.fn(),
  batch: vi.fn(),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    info: () => {},
    debug: () => {},
    warn: () => {},
  }),
}));
vi.mock("@/tools/llm-chat/stores/llmChatStore", () => ({
  useLlmChatStore: () => mock.store,
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ agents: [] }),
}));
vi.mock("@/tools/st-worldbook-manager/stores/worldbookStore", () => ({
  useWorldbookStore: () => ({ initializeSync: () => {} }),
}));
vi.mock("@/composables/useDetachedManager", () => ({
  useDetachedManager: () => ({
    detachedComponents: ref([]),
    detachedWindows: ref(new Map()),
  }),
}));
vi.mock("@/tools/llm-chat/composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: ref(null) }),
}));
vi.mock("@/tools/llm-chat/stores/toolCallingStore", () => ({
  useToolCallingStore: () => ({ pendingRequests: [] }),
}));
vi.mock("@/composables/useWindowSyncBus", () => ({
  useWindowSyncBus: () => ({
    windowType: "main",
    hasDownstreamWindows: mock.downstream,
    onActionRequest: () => {},
    onInitialStateRequest: mock.initial,
    onReconnect: vi.fn(),
    syncState: mock.send,
    syncStateBatch: mock.batch,
  }),
}));
import { useLlmChatSync } from "../useLlmChatSync";

afterEach(() => {
  vi.useRealTimers();
});

it("sends the draft then the saved selection, keeping history out of reconnects and live updates", async () => {
  vi.useFakeTimers();
  const detail = {
    id: "A",
    activeLeafId: "root",
    repositoryRevision: 0,
    nodes: { root: { text: "" } },
  };
  mock.store = reactive({
    sessions: [],
    favoriteFolders: [],
    currentSessionDetail: detail,
    newSessionDraft: { index: { id: "A" }, detail },
  });
  mock.downstream = ref(true);
  const app = createApp(
    defineComponent({
      setup() {
        useLlmChatSync();
        return () => h("div");
      },
    })
  );
  app.mount(document.createElement("div"));
  try {
    const initial = mock.initial.mock.calls[0][0];
    await initial("chat-area");
    expect(mock.batch.mock.calls[0][0]).toContainEqual(
      expect.objectContaining({
        stateType: "chat-selection",
        data: { kind: "draft", draft: mock.store.newSessionDraft },
      })
    );
    const saved = mock.store.currentSessionDetail;
    mock.store.newSessionDraft = null;
    saved.repositoryRevision = 1;
    await nextTick();
    await vi.advanceTimersByTimeAsync(200);
    expect(mock.send.mock.calls[0].slice(0, 2)).toEqual([
      "chat-selection",
      {
        kind: "saved",
        sessionId: "A",
        activeLeafId: "root",
        repositoryRevision: 1,
      },
    ]);
    mock.send.mockClear();
    mock.store.isSending = true;
    saved.nodes.root.text = "history-marker";
    await nextTick();
    await vi.advanceTimersByTimeAsync(4500);
    expect(mock.send).not.toHaveBeenCalled();
    mock.downstream.value = false;
    await nextTick();
    mock.downstream.value = true;
    await nextTick();
    saved.activeLeafId = "sibling";
    await nextTick();
    await vi.advanceTimersByTimeAsync(200);
    expect(
      mock.send.mock.calls.map(([key, value]) => [key, value.activeLeafId])
    ).toEqual([["chat-selection", "sibling"]]);
    await initial("chat-input");
    const batch = mock.batch.mock.calls.at(-1)![0];
    expect(batch).toContainEqual(
      expect.objectContaining({
        stateType: "chat-selection",
        data: expect.objectContaining({ activeLeafId: "sibling" }),
      })
    );
    expect(JSON.stringify(batch)).not.toContain("history-marker");
  } finally {
    app.unmount();
  }
});
