// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { createToolStatusCheckpoint } from "./tool-status-checkpoint";

afterEach(() => vi.useRealTimers());

it("publishes the latest parallel tool statuses during a long batch and flushes its tail", async () => {
  vi.useFakeTimers();
  let state = "pending";
  const saved: string[] = [];
  const checkpoint = createToolStatusCheckpoint(() => {
    saved.push(state);
  });
  for (const next of ["executing", "awaiting_approval", "completed"]) {
    state = next;
    checkpoint.schedule();
  }
  await vi.advanceTimersByTimeAsync(50);
  expect(saved).toEqual(["completed"]);
  state = "second tool executing";
  checkpoint.schedule();
  await checkpoint.flush();
  await vi.runAllTimersAsync();
  expect(saved).toEqual(["completed", "second tool executing"]);
});

it("serializes saves and includes changes received while a save is in flight", async () => {
  let finish!: () => void;
  let finishSecond!: () => void;
  let startSecond!: () => void;
  const secondStarted = new Promise<void>((resolve) => {
    startSecond = resolve;
  });
  let state = "executing";
  const saved: string[] = [];
  const checkpoint = createToolStatusCheckpoint(async () => {
    saved.push(state);
    if (saved.length === 1)
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    else {
      startSecond();
      await new Promise<void>((resolve) => {
        finishSecond = resolve;
      });
    }
  });
  checkpoint.schedule();
  const flushing = checkpoint.flush();
  await Promise.resolve();
  state = "completed";
  checkpoint.schedule();
  let boundaryDone = false;
  const boundary = checkpoint.flush().then(() => {
    boundaryDone = true;
  });
  expect(saved).toEqual(["executing"]);
  finish();
  await secondStarted;
  await Promise.resolve();
  expect(boundaryDone).toBe(false);
  finishSecond();
  await Promise.all([flushing, boundary]);
  expect(saved).toEqual(["executing", "completed"]);
});

it("returns a background persistence failure when the batch drains", async () => {
  vi.useFakeTimers();
  const failure = new Error("disk full");
  const checkpoint = createToolStatusCheckpoint(async () => {
    throw failure;
  });
  checkpoint.schedule();
  await vi.advanceTimersByTimeAsync(50);
  await expect(checkpoint.flush()).rejects.toBe(failure);
});
