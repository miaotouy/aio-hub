// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { SidecarJobOwner, type JobDefinition } from "./jobs";
import type { ToolCallContext } from "../tools/types";
import { ToolRecoveryError } from "../tools/types";
const definition: JobDefinition = {
  progressEvent: "progress",
  completionEvent: "done",
  failureEvent: "failed",
  cancelledEvent: "cancelled",
  cancelMethod: "cancel",
  idleTimeoutMs: 1000,
};
const context = (): ToolCallContext => ({
  taskId: "task",
  signal: new AbortController().signal,
  settings: {},
  reportProgress: vi.fn(),
  requestApproval: async () => {},
});
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
it("ignores events from an earlier resident generation even with the current job identifier", async () => {
  const owner = new SidecarJobOwner(),
    submitted = gate();
  let jobId = "";
  let settled = false;
  const work = owner.run(
    "ocr",
    definition,
    "submit",
    { images: [] },
    context(),
    {
      start: async () => "current",
      stop: async () => {},
      send: async (_method, args) => {
        jobId = args.jobId as string;
        submitted.resolve();
        return { accepted: true, jobId };
      },
    }
  );
  void work.finally(() => {
    settled = true;
  });
  await submitted.promise;
  const event = JSON.stringify({
    type: "event",
    event: "done",
    data: { jobId, results: [] },
  });
  owner.receive("ocr", "previous", "event", "done", event);
  await Promise.resolve();
  expect(settled).toBe(false);
  owner.receive("ocr", "current", "event", "done", event);
  expect(await work).toEqual({ results: [] });
});
it("rejects an invalid acknowledgement after an early terminal event and waits for physical cleanup", async () => {
  const owner = new SidecarJobOwner(),
    stopping = gate(),
    released = gate();
  let settled = false;
  const work = owner.run(
    "ocr",
    definition,
    "submit",
    { images: [] },
    context(),
    {
      start: async () => "current",
      stop: async () => {
        stopping.resolve();
        await released.promise;
      },
      send: async (_method, args) => {
        owner.receive(
          "ocr",
          "current",
          "event",
          "done",
          JSON.stringify({ data: { jobId: args.jobId, results: [] } })
        );
        return { accepted: true, jobId: "foreign" };
      },
    }
  );
  const rejected = expect(work).rejects.toMatchObject({
    code: "PLUGIN_JOB_ACK_INVALID",
  });
  void work.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    }
  );
  await stopping.promise;
  expect(settled).toBe(false);
  released.resolve();
  await rejected;
});
it("retains a recovery failure and refuses subsequent work on an unconfirmed process", async () => {
  const owner = new SidecarJobOwner();
  let generation = "current";
  const send = vi.fn(
    async (
      _method: string,
      args: import("../../shared/runtime/tools").ToolArguments
    ): Promise<import("../../shared/runtime/tools").JsonValue> => {
      if (generation === "current") return { accepted: false };
      owner.receive(
        "ocr",
        generation,
        "event",
        "done",
        JSON.stringify({ data: { jobId: args.jobId, results: [] } })
      );
      return { accepted: true, jobId: args.jobId };
    }
  );
  const port = {
    start: async () => generation,
    stop: async () => {
      throw Error("Host termination failed");
    },
    send,
  };
  const run = () =>
    owner.run("ocr", definition, "submit", { images: [] }, context(), port);
  await expect(run()).rejects.toBeInstanceOf(ToolRecoveryError);
  await expect(run()).rejects.toBeInstanceOf(ToolRecoveryError);
  expect(send).toHaveBeenCalledTimes(1);
  generation = "recovered";
  await expect(run()).resolves.toEqual({ results: [] });
});
