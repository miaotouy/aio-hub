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
    cancel: vi.fn(async () => snapshot(3, "cancelled")),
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
