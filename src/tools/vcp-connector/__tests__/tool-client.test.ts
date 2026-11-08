// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect, vi } from "vitest";
import { createVcpToolClient } from "@/shared/vcp/tool-client";
import type { ToolTaskSnapshot } from "@/shared/runtime/tools";
const command = {
  toolId: "aio-file-operator",
  method: "append_file",
  args: { path: "C:/note", content: "body" },
  source: { serverId: "wss://fixture.invalid/ws", requestId: "request" },
};
it("cancels an accepted backend task promptly even when its observation transport is stalled", async () => {
  let ready!: () => void;
  const started = new Promise<void>((r) => (ready = r)),
    controller = new AbortController(),
    cancel = vi.fn().mockResolvedValue({});
  const client = createVcpToolClient(
    { call: async () => ({ id: "task" }) as ToolTaskSnapshot },
    {
      waitForTask: () => {
        ready();
        return new Promise(() => {});
      },
      cancel,
    }
  );
  const result = client.execute(command, { signal: controller.signal });
  await started;
  controller.abort(Error("connection closed"));
  await expect(result).rejects.toThrow("connection closed");
  expect(cancel).toHaveBeenCalledExactlyOnceWith("task");
});
it("cancels a late acceptance after the caller has already stopped waiting", async () => {
  let accept!: (value: ToolTaskSnapshot) => void;
  const acceptance = new Promise<ToolTaskSnapshot>((r) => (accept = r)),
    controller = new AbortController(),
    cancel = vi.fn().mockResolvedValue({}),
    waitForTask = vi.fn();
  const client = createVcpToolClient(
    { call: () => acceptance },
    { waitForTask, cancel }
  );
  const result = client.execute(command, { signal: controller.signal });
  controller.abort(Error("cancelled"));
  await expect(result).rejects.toThrow("cancelled");
  accept({ id: "late-task" } as ToolTaskSnapshot);
  await vi.waitFor(() =>
    expect(cancel).toHaveBeenCalledExactlyOnceWith("late-task")
  );
  expect(waitForTask).not.toHaveBeenCalled();
});
