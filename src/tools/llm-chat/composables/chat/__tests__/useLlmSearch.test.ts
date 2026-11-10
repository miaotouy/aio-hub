// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope } from "vue";
import { flushPromises } from "@vue/test-utils";
import { useLlmSearch } from "../useLlmSearch";
import type {
  ChatSearchEvent,
  ChatSearchOutcome,
  ChatSearchResult,
} from "@/shared/runtime/chat-search";
const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  cancel: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("@/services/backend-chat-search-client", () => ({
  backendChatSearchClient: mocks,
}));
vi.mock("@/platform/native/events", () => ({ listen: mocks.listen }));
vi.mock("../../../composables/settings/useChatSettings", () => ({
  useChatSettings: () => ({
    settings: { uiPreferences: { searchResultLimit: 20 } },
  }),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ debug: vi.fn() }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn() }),
}));
let listeners: Set<(event: { payload: ChatSearchEvent }) => void>;
const item = (id: string): ChatSearchResult => ({
  id,
  kind: "session",
  title: id,
  matches: [],
  path: "llm-chat/sessions/" + id + ".json",
});
const outcome = (results: ChatSearchResult[] = []): ChatSearchOutcome => ({
  results,
  filesScanned: results.length,
  filesMatched: results.length,
  durationMs: 1,
  canceled: false,
  truncated: false,
});
const send = (requestId: string, id: string) => {
  for (const listener of listeners)
    listener({
      payload: {
        requestId,
        payload: { type: "resultBatch", data: [item(id)] },
      },
    });
};
beforeEach(() => {
  listeners = new Set();
  mocks.search.mockReset().mockResolvedValue(outcome());
  mocks.cancel.mockReset().mockResolvedValue(true);
  mocks.listen.mockReset().mockImplementation(async (_event, listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
});
afterEach(() => {
  vi.useRealTimers();
});
// Public consumer contract: debounce cancellation, isolated identities, final reconciliation and scoped cleanup.
describe("LLM search request ownership", () => {
  it("invalidates a queued debounce on clearing and permits a later query", async () => {
    vi.useFakeTimers();
    const search = useLlmSearch({ debounceMs: 300, scope: "session" });
    search.search("旧面板搜索");
    search.clearSearch();
    await vi.advanceTimersByTimeAsync(350);
    expect(mocks.search).not.toHaveBeenCalled();
    search.search("当前面板搜索");
    await vi.advanceTimersByTimeAsync(350);
    expect(mocks.search).toHaveBeenCalledOnce();
    expect(mocks.search.mock.calls[0][0]).toMatchObject({
      query: "当前面板搜索",
      scope: "session",
      limit: 20,
    });
    expect(listeners.size).toBe(0);
    search.clearSearch();
  });
  it("ignores late batches, final snapshots and failures from superseded queries", async () => {
    let rejectOld!: (e: Error) => void;
    mocks.search.mockImplementation((input) =>
      input.query === "old"
        ? new Promise((_resolve, reject) => (rejectOld = reject))
        : Promise.resolve(outcome([item("current")]))
    );
    const search = useLlmSearch(),
      old = search.searchImmediate("old");
    await flushPromises();
    const oldId = mocks.search.mock.calls[0][0].requestId;
    await search.searchImmediate("new");
    send(oldId, "stale");
    rejectOld(Error("old failed late"));
    await old;
    expect(search.searchResults.value.map((r) => r.id)).toEqual(["current"]);
    expect(search.searchError.value).toBeNull();
    expect(search.isSearching.value).toBe(false);
    expect(listeners.size).toBe(0);
  });
  it.each(["clear", "empty-query", "dispose"] as const)(
    "keeps a cleared panel empty after %s and a delayed final reply",
    async (action) => {
      let finish!: (v: ChatSearchOutcome) => void;
      mocks.search.mockImplementationOnce(
        () => new Promise((r) => (finish = r))
      );
      const scope = effectScope();
      const search = scope.run(() => useLlmSearch())!,
        pending = search.searchImmediate("old");
      await flushPromises();
      const id = mocks.search.mock.calls[0][0].requestId;
      if (action === "dispose") scope.stop();
      else if (action === "empty-query") await search.searchImmediate("");
      else search.clearSearch();
      send(id, "stale");
      finish(outcome([item("stale")]));
      await pending;
      expect(search.searchResults.value).toEqual([]);
      expect(search.filesScanned.value).toBe(0);
      expect(search.isSearching.value).toBe(false);
      expect(mocks.cancel).toHaveBeenCalledWith(id);
    }
  );
  it("cancels one consumer without affecting a concurrent consumer and reconciles final results", async () => {
    const finishes = new Map<string, (v: ChatSearchOutcome) => void>();
    mocks.search.mockImplementation(
      (input) => new Promise((r) => finishes.set(input.requestId, r))
    );
    const left = useLlmSearch(),
      right = useLlmSearch(),
      a = left.searchImmediate("left"),
      b = right.searchImmediate("right");
    await flushPromises();
    const aId = mocks.search.mock.calls[0][0].requestId,
      bId = mocks.search.mock.calls[1][0].requestId;
    left.clearSearch();
    send(bId, "partial");
    expect(right.searchResults.value.map((r) => r.id)).toEqual(["partial"]);
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith(aId);
    finishes.get(aId)!(outcome([item("discarded")]));
    finishes.get(bId)!(outcome([item("partial"), item("final-only")]));
    await Promise.all([a, b]);
    expect(left.searchResults.value).toEqual([]);
    expect(right.searchResults.value.map((r) => r.id)).toEqual([
      "partial",
      "final-only",
    ]);
    expect(right.filesMatched.value).toBe(2);
    expect(listeners.size).toBe(0);
  });
  it("releases a late subscription after scope disposal without starting backend work", async () => {
    let attach!: (stop: () => void) => void;
    const stop = vi.fn();
    mocks.listen.mockImplementationOnce(() => new Promise((r) => (attach = r)));
    const scope = effectScope(),
      search = scope.run(() => useLlmSearch())!,
      pending = search.searchImmediate("draft");
    await flushPromises();
    scope.stop();
    attach(stop);
    await pending;
    expect(stop).toHaveBeenCalledOnce();
    expect(mocks.search).not.toHaveBeenCalled();
    expect(search.isSearching.value).toBe(false);
  });
  it("shows subscription failures and leaves the loading state settled", async () => {
    mocks.listen.mockRejectedValueOnce(Error("connection unavailable"));
    const search = useLlmSearch();
    await search.searchImmediate("query");
    expect(search.searchError.value).toBe("connection unavailable");
    expect(search.isSearching.value).toBe(false);
    expect(mocks.search).not.toHaveBeenCalled();
  });
});
