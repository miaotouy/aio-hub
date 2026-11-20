// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { SubAgentTaskProjection } from "./sub-agent-task-projection";
import type { SubAgentTaskSnapshot } from "../shared/runtime/sub-agents";
const snapshot = (seq = 1, state: SubAgentTaskSnapshot["state"] = "running") =>
  ({
    taskId: "child",
    seq,
    state,
    createdAt: "2026-11-08T00:00:00Z",
    updatedAt: "2026-11-08T00:00:00Z",
  }) as SubAgentTaskSnapshot;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture() {
  const client = {
    list: vi.fn(async () => [snapshot()]),
    history: vi.fn(
      async (
        _query: import("../shared/runtime/sub-agents").SubAgentHistoryQuery
      ): Promise<
        import("../shared/runtime/sub-agents").SubAgentHistoryPage
      > => ({ tasks: [] })
    ),
    get: vi.fn(async (_id: string) => snapshot()),
    cancel: vi.fn(async () => snapshot(3, "cancelled")),
    clearResult: vi.fn(async (_id: string) => ({
      ...snapshot(4, "completed"),
      resultClearedAt: "2026-11-10T00:00:00.000Z",
    })),
    sendMessage: vi.fn(
      async (_command: {
        operationId: string;
        taskId: string;
        message: string;
      }) => ({ taskId: "child", appended: true })
    ),
  };
  return { client, view: new SubAgentTaskProjection(client, 100) };
}
afterEach(() => vi.useRealTimers());
it("keeps a command receipt when an older or missing list arrives late", async () => {
  const { client, view } = fixture();
  await view.refresh();
  const late = deferred<SubAgentTaskSnapshot[]>();
  client.list.mockReturnValueOnce(late.promise);
  const refresh = view.refresh();
  await view.cancel("child");
  late.resolve([snapshot(1)]);
  await refresh;
  expect(view.getSnapshot("child")?.state).toBe("cancelled");
  const missing = deferred<SubAgentTaskSnapshot[]>();
  client.list.mockReturnValueOnce(missing.promise);
  const second = view.refresh();
  await view.cancel("child");
  missing.resolve([]);
  await second;
  expect(view.listTasks()).toHaveLength(1);
  client.list.mockResolvedValueOnce([]);
  await view.refresh();
  expect(view.listTasks()).toEqual([]);
});
it("retains the last snapshot on transport failure and clears the error after reconnecting", async () => {
  const { client, view } = fixture();
  await view.refresh();
  client.list.mockRejectedValueOnce(new Error("后台正在重连，请稍后重试"));
  await expect(view.refresh()).rejects.toThrow("重连");
  expect(view.error).toContain("重连");
  expect(view.getSnapshot("child")?.state).toBe("running");
  client.list.mockResolvedValueOnce([snapshot(2, "completed")]);
  await view.refresh();
  expect(view.error).toBeNull();
  const copy = view.listTasks()[0];
  copy.state = "running";
  expect(view.getSnapshot("child")?.state).toBe("completed");
});
it("shares one observer and releases polling without cancelling accepted work", async () => {
  vi.useFakeTimers();
  const { client, view } = fixture();
  const first = view.subscribe(vi.fn()),
    second = view.subscribe(vi.fn());
  await view.refresh();
  await vi.advanceTimersByTimeAsync(100);
  expect(client.list).toHaveBeenCalledTimes(2);
  first();
  await vi.advanceTimersByTimeAsync(100);
  expect(client.list).toHaveBeenCalledTimes(3);
  second();
  await vi.advanceTimersByTimeAsync(1000);
  expect(client.list).toHaveBeenCalledTimes(3);
  expect(client.cancel).not.toHaveBeenCalled();
});
it("retries uncertain guidance with the same operation identity and renews it for a new message", async () => {
  const { client, view } = fixture();
  client.sendMessage.mockRejectedValueOnce(new Error("回复超时"));
  await expect(view.appendGuidance("child", "补充要求")).rejects.toThrow(
    "超时"
  );
  await view.appendGuidance("child", "补充要求");
  expect(client.sendMessage.mock.calls[0][0]).toEqual(
    client.sendMessage.mock.calls[1][0]
  );
  await view.appendGuidance("child", "新的要求");
  expect(client.sendMessage.mock.calls[2][0].operationId).not.toBe(
    client.sendMessage.mock.calls[0][0].operationId
  );
});
it("pages cold history once, keeps older selections across polling and refreshes their restored snapshots", async () => {
  const { client, view } = fixture();
  const old = { ...snapshot(2, "completed"), taskId: "old" };
  client.history.mockResolvedValueOnce({
    tasks: [old],
    next: { createdAt: old.createdAt, taskId: old.taskId },
  });
  await view.refresh();
  expect(view.hasMore).toBe(true);
  client.get.mockResolvedValueOnce(old);
  await view.ensure("old");
  const page =
    deferred<import("../shared/runtime/sub-agents").SubAgentHistoryPage>();
  client.history.mockReturnValueOnce(page.promise);
  const first = view.loadMore(),
    duplicate = view.loadMore();
  expect(first).toBe(duplicate);
  const older = { ...old, taskId: "older" };
  page.resolve({ tasks: [older] });
  await first;
  expect(view.hasMore).toBe(false);
  client.get.mockImplementation(async (id) => ({
    ...old,
    taskId: id,
    seq: 8,
    lastOperationSummary: "restored",
  }));
  const stop = view.subscribe(
    () => {},
    () => ["old"]
  );
  await view.refresh();
  expect(client.get.mock.calls.flat()).not.toContain("older");
  expect(view.getSnapshot("older")?.seq).toBe(2);
  expect(view.getSnapshot("old")?.lastOperationSummary).toBe("restored");
  expect(view.listTasks()).toHaveLength(3);
  stop();
  client.get.mockClear();
  await view.refresh();
  expect(client.get).not.toHaveBeenCalled();
});
it("recovers a cold dispatch card by identity and retries a failed page without advancing its cursor", async () => {
  const { client, view } = fixture();
  client.get.mockResolvedValueOnce({
    ...snapshot(4, "completed"),
    taskId: "cold",
  });
  await view.ensure("cold");
  client.history.mockRejectedValueOnce(new Error("暂时无法读取"));
  await expect(view.loadMore()).rejects.toThrow("暂时无法读取");
  expect(view.hasMore).toBe(true);
  expect(view.loadingHistory).toBe(false);
  client.history.mockResolvedValueOnce({ tasks: [] });
  await view.loadMore();
  expect(view.getSnapshot("cold")?.state).toBe("completed");
  expect(client.history.mock.calls.slice(0, 2).map(([query]) => query)).toEqual(
    [{ limit: 50 }, { limit: 50 }]
  );
});
it("replaces the recent history window without retaining every record ever polled", async () => {
  const { client, view } = fixture();
  client.history.mockResolvedValueOnce({
    tasks: [{ ...snapshot(1, "completed"), taskId: "previous-recent" }],
  });
  await view.refresh();
  client.history.mockResolvedValueOnce({
    tasks: [{ ...snapshot(1, "completed"), taskId: "latest-recent" }],
  });
  await view.refresh();
  expect(view.getSnapshot("previous-recent")).toBeUndefined();
  expect(view.getSnapshot("latest-recent")?.state).toBe("completed");
  expect(client.get).not.toHaveBeenCalled();
});
it("discovers newly available history after an initially empty connection without losing the next-page position", async () => {
  const { client, view } = fixture();
  await view.refresh();
  expect(view.hasMore).toBe(false);
  const old = { ...snapshot(1, "completed"), taskId: "old" };
  client.history.mockResolvedValueOnce({
    tasks: [old],
    next: { createdAt: old.createdAt, taskId: old.taskId },
  });
  await view.refresh();
  expect(view.hasMore).toBe(true);
  client.history.mockResolvedValueOnce({
    tasks: [{ ...old, taskId: "older" }],
  });
  await view.loadMore();
  expect(client.history.mock.calls[2][0].before).toEqual({
    createdAt: old.createdAt,
    taskId: old.taskId,
  });
  expect(view.hasMore).toBe(false);
});
it("retries a cold card after reconnecting while an unavailable historical identity leaves active polling usable", async () => {
  const { client, view } = fixture();
  client.get.mockRejectedValueOnce(new Error("后台重连中"));
  await expect(view.ensure("cold")).rejects.toThrow("重连");
  client.get.mockImplementation(async (id) => {
    if (id === "missing") throw new Error("任务不存在");
    return { ...snapshot(3, "completed"), taskId: id };
  });
  await expect(view.ensure("missing")).rejects.toThrow("不存在");
  const stop = view.subscribe(
    () => {},
    () => ["cold", "missing"]
  );
  await view.refresh();
  stop();
  expect(view.getSnapshot("cold")?.state).toBe("completed");
  expect(view.getSnapshot("child")?.state).toBe("running");
  expect(view.error).toBeNull();
});
it("applies a summary clear receipt despite an older late read and preserves a different current task", async () => {
  const { client, view } = fixture();
  await view.refresh();
  const late = deferred<SubAgentTaskSnapshot[]>();
  client.list.mockReturnValueOnce(late.promise);
  const refreshing = view.refresh();
  const cleared = await view.clearResult("child");
  late.resolve([snapshot(2, "completed"), { ...snapshot(), taskId: "other" }]);
  await refreshing;
  expect(view.getSnapshot("child")).toEqual(cleared);
  expect(view.getSnapshot("other")?.state).toBe("running");
  expect(client.clearResult).toHaveBeenCalledWith("child");
});
