// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { RepositoryAccessScope } from "./access";
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
// Protect request concurrency, exclusive restore admission and physical cleanup before reuse.
it("keeps ordinary requests concurrent and refuses restore until all existing requests settle", async () => {
  const scope = new RepositoryAccessScope(),
    first = deferred(),
    second = deferred();
  const a = scope.run(() => first.promise),
    b = scope.run(() => second.promise);
  const restore = vi.fn();
  try {
    await expect(scope.restore(restore)).rejects.toMatchObject({
      code: "REPOSITORY_REQUESTS_ACTIVE",
    });
    first.resolve();
    await a;
    await expect(scope.restore(restore)).rejects.toMatchObject({
      code: "REPOSITORY_REQUESTS_ACTIVE",
    });
    expect(restore).not.toHaveBeenCalled();
  } finally {
    first.resolve();
    second.resolve();
    await Promise.all([a, b]);
  }
  await scope.restore(restore);
  expect(restore).toHaveBeenCalledOnce();
});
it("excludes new requests and competing imports throughout held restore", async () => {
  const scope = new RepositoryAccessScope(),
    hold = deferred(),
    action = vi.fn();
  const restoring = scope.restore(() => hold.promise);
  try {
    await expect(scope.run(action)).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
    await expect(scope.restore(action)).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
    expect(action).not.toHaveBeenCalled();
  } finally {
    hold.resolve();
    await restoring;
  }
  await expect(scope.run(() => "available")).resolves.toBe("available");
});
it("retains admission through asynchronous error cleanup and then releases it", async () => {
  const scope = new RepositoryAccessScope(),
    cleaning = deferred(),
    release = deferred();
  const error = Error("restore failed");
  const restoring = scope.restore(async () => {
    try {
      throw error;
    } finally {
      cleaning.resolve();
      await release.promise;
    }
  });
  const failed = expect(restoring).rejects.toBe(error);
  await cleaning.promise;
  try {
    await expect(scope.run(() => null)).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
  } finally {
    release.resolve();
    await failed;
  }
  await expect(scope.run(() => 42)).resolves.toBe(42);
});
it("stops admission and drains active work before shutdown can close owners", async () => {
  const scope = new RepositoryAccessScope(),
    hold = deferred(),
    drained = vi.fn();
  const request = scope.run(() => hold.promise);
  scope.stop();
  const draining = scope.drain().then(drained);
  try {
    await expect(scope.run(() => null)).rejects.toMatchObject({
      code: "RUNTIME_STOPPED",
    });
    await expect(scope.restore(() => null)).rejects.toMatchObject({
      code: "RUNTIME_STOPPED",
    });
    expect(drained).not.toHaveBeenCalled();
  } finally {
    hold.resolve();
    await request;
    await draining;
  }
  expect(drained).toHaveBeenCalledOnce();
  await scope.drain();
});
it("drains a restore already admitted when shutdown begins", async () => {
  const scope = new RepositoryAccessScope(),
    hold = deferred(),
    drained = vi.fn();
  const restoring = scope.restore(() => hold.promise);
  scope.stop();
  const draining = scope.drain().then(drained);
  try {
    await Promise.resolve();
    expect(drained).not.toHaveBeenCalled();
  } finally {
    hold.resolve();
    await restoring;
    await draining;
  }
  expect(drained).toHaveBeenCalledOnce();
});
it("releases ordinary admission after synchronous exceptions", async () => {
  const scope = new RepositoryAccessScope(),
    error = Error("request failed");
  await expect(
    scope.run(() => {
      throw error;
    })
  ).rejects.toBe(error);
  await expect(scope.restore(() => "restored")).resolves.toBe("restored");
});
