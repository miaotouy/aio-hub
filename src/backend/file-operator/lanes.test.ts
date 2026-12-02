// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { expect, it, vi } from "vitest";
import { FileOperationLanes } from "./lanes";
import { deferred } from "../tools/__tests__/fixture";

// Keep path resolution deterministic while exercising the reservation scheduler.
vi.mock("../../background-runtime/host/file-security", async (original) => ({
  ...(await original<
    typeof import("../../background-runtime/host/file-security")
  >()),
  canonicalPath: async (value: string) => path.resolve(value),
}));
const signal = () => new AbortController().signal;
const directory = path.resolve("lane-fixture");

it("shares overlapping readers and waits for every reader before writing", async () => {
  const lanes = new FileOperationLanes();
  const firstEntered = deferred();
  let secondEntered = false;
  const firstRelease = deferred(),
    secondRelease = deferred();
  const write = vi.fn(async () => "written");
  const first = lanes.run(
    [directory],
    signal(),
    async () => {
      firstEntered.resolve();
      await firstRelease.promise;
    },
    "read"
  );
  await firstEntered.promise;
  const second = lanes.run(
    [path.join(directory, "note.txt")],
    signal(),
    async () => {
      secondEntered = true;
      await secondRelease.promise;
    },
    "read"
  );
  const writer = lanes.run([directory], signal(), write);
  try {
    await vi.waitFor(() => expect(secondEntered).toBe(true));
    firstRelease.resolve();
    await first;
    expect(write).not.toHaveBeenCalled();
  } finally {
    firstRelease.resolve();
    secondRelease.resolve();
    await Promise.all([first, second, writer]);
  }
  expect(write).toHaveBeenCalledOnce();
});

it("keeps a queued writer ahead of later readers on the same path", async () => {
  const lanes = new FileOperationLanes();
  const entered = deferred(),
    release = deferred();
  const events: string[] = [];
  const first = lanes.run(
    [directory],
    signal(),
    async () => {
      entered.resolve();
      await release.promise;
    },
    "read"
  );
  await entered.promise;
  const writer = lanes.run([directory], signal(), async () => {
    events.push("write");
  });
  const later = lanes.run(
    [path.join(directory, "note.txt")],
    signal(),
    async () => {
      events.push("read");
    },
    "read"
  );
  release.resolve();
  await Promise.all([first, writer, later]);
  expect(events).toEqual(["write", "read"]);
});

it("cancels a waiting writer without releasing the active reader reservation", async () => {
  const lanes = new FileOperationLanes();
  const entered = deferred(),
    release = deferred();
  const controller = new AbortController();
  const active = lanes.run(
    [directory],
    signal(),
    async () => {
      entered.resolve();
      await release.promise;
    },
    "read"
  );
  await entered.promise;
  const cancelled = lanes.run([directory], controller.signal, async () => {
    throw new Error("must not write");
  });
  const rejection = expect(cancelled).rejects.toThrow("cancel queued write");
  controller.abort(new Error("cancel queued write"));
  await rejection;
  const write = vi.fn(async () => {});
  const next = lanes.run([directory], signal(), write);
  await lanes.run([path.resolve("unrelated-lane")], signal(), async () => {});
  expect(write).not.toHaveBeenCalled();
  release.resolve();
  await Promise.all([active, next]);
  expect(write).toHaveBeenCalledOnce();
});
