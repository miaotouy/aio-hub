// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  DistilleryNativeOwner,
  distilleryFetchRequest,
  type DistilleryNativeSession,
  type DistilleryFetchRequest,
} from "../../background-runtime/web-distillery/native";
const reply = (url = "https://example.test/") =>
  JSON.stringify({
    url,
    html: "Body",
    statusCode: 200,
    responseHeaders: {},
    contentLength: 4,
    isChallengePage: false,
  });
let owner: DistilleryNativeOwner,
  runtimes: FakeRuntime[],
  cleanup: (() => void)[],
  tearingDown: boolean;
class FakeRuntime {
  run = vi.fn(async (_command: string, _args: string, _network: string) =>
    reply()
  );
  cancel = vi.fn();
  shutdown = vi.fn(async () => {});
  constructor() {
    runtimes.push(this);
  }
}
const signal = () => new AbortController().signal;
const tick = async () => {
  for (let i = 0; i < 15; i++) await Promise.resolve();
};
function deferred<T>(value: T) {
  let finish!: () => void;
  const promise = new Promise<T>((resolve) => {
    finish = () => resolve(value);
  });
  cleanup.push(finish);
  if (tearingDown) finish();
  return { promise, finish };
}
beforeEach(() => {
  runtimes = [];
  cleanup = [];
  tearingDown = false;
  owner = new DistilleryNativeOwner(
    "runtime",
    async () => ({ mode: "none" }),
    () => ({ WebDistilleryRuntime: FakeRuntime })
  );
});
afterEach(async () => {
  tearingDown = true;
  for (const finish of cleanup) finish();
  await owner.shutdown();
});

it("isolates native handles, freezes request data and revokes escaped sessions after their scope", async () => {
  const request = {
    url: "https://example.test/",
    headers: { "X-Saved": "old" },
    cookies: "identity=first",
  };
  let escaped!: DistilleryNativeSession;
  const first = owner.withSession(signal(), async (session) => {
    escaped = session;
    const pending = session.fetch(request);
    request.headers["X-Saved"] = "new";
    request.cookies = "identity=changed";
    return pending;
  });
  const second = owner.withSession(signal(), (s) =>
    s.fetch({ url: request.url, cookies: "identity=second" })
  );
  await Promise.all([first, second]);
  expect(runtimes).toHaveLength(2);
  expect(JSON.parse(runtimes[0].run.mock.calls[0][1])).toMatchObject({
    options: { headers: { "X-Saved": "old" } },
    cookies: "identity=first",
  });
  expect(JSON.parse(runtimes[1].run.mock.calls[0][1])).toMatchObject({
    cookies: "identity=second",
  });
  expect(
    runtimes.every((runtime) => runtime.shutdown.mock.calls.length === 1)
  ).toBe(true);
  await expect(escaped.fetch({ url: request.url })).rejects.toMatchObject({
    code: "DISTILLERY_CLOSED",
  });
});

it("holds capacity through cancellation and native shutdown, then permits fresh work", async () => {
  const abort = new AbortController();
  const calls: ReturnType<typeof deferred<string>>[] = [];
  const pending = Array.from({ length: 8 }, (_, index) =>
    owner
      .withSession(index === 0 ? abort.signal : signal(), async (session) => {
        const runtime = runtimes[index];
        const call = deferred(reply());
        calls.push(call);
        runtime.run.mockImplementationOnce(() => call.promise);
        return session.fetch({ url: "https://example.test/" });
      })
      .catch((error) => error)
  );
  await tick();
  expect(runtimes).toHaveLength(8);
  const close = deferred<void>(undefined);
  runtimes[0].shutdown.mockImplementationOnce(() => close.promise);
  abort.abort(new Error("user cancelled"));
  await expect(
    owner.withSession(signal(), async () => 1)
  ).rejects.toMatchObject({ code: "DISTILLERY_BUSY" });
  calls[0].finish();
  await tick();
  expect(runtimes[0].shutdown).toHaveBeenCalledOnce();
  await expect(
    owner.withSession(signal(), async () => 1)
  ).rejects.toMatchObject({ code: "DISTILLERY_BUSY" });
  close.finish();
  expect(await pending[0]).toMatchObject({ message: "user cancelled" });
  expect(await owner.withSession(signal(), async () => 1)).toBe(1);
  for (const call of calls.slice(1)) call.finish();
  await Promise.all(pending);
});

it("cancels and drains outstanding native calls when their callback fails", async () => {
  const native = deferred(reply());
  const fault = new Error("callback failed");
  let settled = false;
  const pending = owner
    .withSession(signal(), async (session) => {
      runtimes[0].run.mockImplementationOnce(() => native.promise);
      void session.fetch({ url: "https://example.test/" }).catch(() => {});
      throw fault;
    })
    .catch((error) => {
      settled = true;
      return error;
    });
  await tick();
  expect(settled).toBe(false);
  expect(runtimes[0].cancel).toHaveBeenCalledOnce();
  native.finish();
  expect(await pending).toBe(fault);
  expect(runtimes[0].shutdown).toHaveBeenCalledOnce();
});

it("waits for cancelled calls on owner shutdown and prevents later native allocation", async () => {
  const native = deferred(reply());
  const pending = owner
    .withSession(signal(), (session) => {
      runtimes[0].run.mockImplementationOnce(() => native.promise);
      return session.fetch({ url: "https://example.test/" });
    })
    .catch((error) => error);
  await tick();
  let stopped = false;
  const stopping = owner.shutdown().then(() => {
    stopped = true;
  });
  await tick();
  expect(stopped).toBe(false);
  expect(runtimes[0].cancel).toHaveBeenCalledOnce();
  await expect(
    owner.withSession(signal(), async () => 1)
  ).rejects.toMatchObject({ code: "DISTILLERY_CLOSED" });
  native.finish();
  await stopping;
  expect(await pending).toMatchObject({ code: "DISTILLERY_CLOSED" });
  expect(runtimes).toHaveLength(1);
});

it("bounds native time and hides credential-bearing native failures", async () => {
  const error = await owner
    .withSession(signal(), (session) => {
      runtimes[0].run.mockRejectedValueOnce(
        new Error("private-query=secret; Cookie:token=secret")
      );
      return session.fetch({ url: "https://example.test/" });
    })
    .catch((error) => error);
  expect(error).toMatchObject({
    code: "NATIVE_REQUEST_FAILED",
    retryable: true,
  });
  expect(error.message).not.toContain("secret");
  vi.useFakeTimers();
  try {
    const native = deferred(reply());
    const pending = owner
      .withSession(signal(), (session) => {
        runtimes[1].run.mockImplementationOnce(() => native.promise);
        return session.fetch({ url: "https://example.test/" });
      })
      .catch((error) => error);
    await tick();
    await vi.advanceTimersByTimeAsync(120000);
    expect(runtimes[1].cancel).toHaveBeenCalledOnce();
    native.finish();
    expect(await pending).toMatchObject({ code: "DISTILLERY_TIMEOUT" });
  } finally {
    vi.useRealTimers();
  }
});

it("validates URL, timeout and header framing before entering native code", async () => {
  for (const value of [
    { url: "file:///private" },
    { url: "https://user:secret@example.test" },
    { url: "https://example.test", timeout: 120001 },
    {
      url: "https://example.test",
      headers: { Cookie: "value\r\nX-Other: injected" },
    },
    { url: "https://example.test", headers: { Host: "another.test" } },
    { url: "https://example.test", cookies: "value\0" },
  ] as DistilleryFetchRequest[])
    expect(() => distilleryFetchRequest(value)).toThrow();
  const abort = new AbortController();
  abort.abort(new Error("cancelled"));
  await expect(owner.withSession(abort.signal, async () => 1)).rejects.toThrow(
    "cancelled"
  );
  expect(runtimes).toHaveLength(0);
});

it("quarantines native cleanup failures instead of accepting further sessions", async () => {
  const result = await owner
    .withSession(signal(), async () => {
      runtimes[0].shutdown.mockRejectedValueOnce(
        new Error("native cleanup failure")
      );
      return 1;
    })
    .catch((error) => error);
  expect(result).toMatchObject({ code: "DISTILLERY_CLEANUP_FAILED" });
  await expect(
    owner.withSession(signal(), async () => 1)
  ).rejects.toMatchObject({ code: "DISTILLERY_CLOSED" });
  expect(runtimes).toHaveLength(1);
});

it("discards a completed result when cancellation arrives during native teardown", async () => {
  const abort = new AbortController();
  const close = deferred<void>(undefined);
  const pending = owner
    .withSession(abort.signal, async () => {
      runtimes[0].shutdown.mockImplementationOnce(() => close.promise);
      return "finished";
    })
    .catch((error) => error);
  await tick();
  expect(runtimes[0].shutdown).toHaveBeenCalledOnce();
  const reason = new Error("cancelled during teardown");
  abort.abort(reason);
  close.finish();
  expect(await pending).toBe(reason);
});

it("starts a browser proxy with detached request headers and one frozen network projection per scope", async () => {
  const network = {
    mode: "custom" as const,
    customUrl: "http://127.0.0.1:8101",
  };
  owner = new DistilleryNativeOwner(
    "runtime",
    async () => network,
    () => ({ WebDistilleryRuntime: FakeRuntime })
  );
  const request = {
    url: "https://example.test/path",
    headers: { "X-Fixture": "saved" },
  };
  const origin = "http://" + "a".repeat(32) + ".localhost:8102";
  for (let index = 0; index < 2; index++) {
    await owner.withSession(signal(), async (session) => {
      runtimes[index].run.mockImplementation(async (command) => {
        if (command === "distillery_configure_proxy_request") {
          network.customUrl = "http://127.0.0.1:8103";
          return "null";
        }
        return command === "distillery_get_proxy_origin"
          ? JSON.stringify(origin)
          : "null";
      });
      const pending = session.startProxy(request);
      request.headers["X-Fixture"] = "later-edit";
      expect(await pending).toBe(origin);
    });
  }
  expect(JSON.parse(runtimes[0].run.mock.calls[0][1])).toEqual({
    url: request.url,
    headers: { "X-Fixture": "saved" },
  });
  expect(
    runtimes[0].run.mock.calls.every(
      (call) => JSON.parse(call[2]).customUrl === "http://127.0.0.1:8101"
    )
  ).toBe(true);
  expect(
    runtimes[1].run.mock.calls.every(
      (call) => JSON.parse(call[2]).customUrl === "http://127.0.0.1:8103"
    )
  ).toBe(true);
});
