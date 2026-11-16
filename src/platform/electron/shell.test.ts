// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
vi.unmock("@/platform/native/shell");
afterEach(() => {
  delete (window as Window & { aiohub?: unknown }).aiohub;
});
async function fixture(fail = false) {
  vi.resetModules();
  const listeners = new Map<string, (message: unknown) => void>();
  const subs = new Map<string, number>();
  let writes: unknown;
  const publish = (event: string, payload: unknown) =>
    listeners.get(event)?.({ event, id: subs.get(event), payload });
  const request = vi.fn(
    async (operation: string, args: Record<string, unknown>) => {
      if (operation === "events.listen")
        subs.set(args.event as string, args.id as number);
      if (operation === "events.unlisten") {
        for (const [event, id] of subs) if (id === args.id) subs.delete(event);
      }
      if (operation === "shell.spawn") {
        if (fail)
          return {
            ok: false,
            error: { code: "ENOENT", message: "missing editor" },
          };
        publish(args.event as string, {
          type: "stdout",
          payload: "早于 pid 返回的输出",
        });
        return { ok: true, value: 123 };
      }
      if (operation === "shell.write") writes = args;
      return {
        ok: true,
        value:
          operation === "shell.execute"
            ? { code: 3, signal: null, stdout: [0, 128, 255], stderr: [] }
            : undefined,
      };
    }
  );
  Object.assign(window, {
    aiohub: {
      platform: "electron",
      request,
      subscribe: (event: string, handler: (message: unknown) => void) => {
        listeners.set(event, handler);
        return () => listeners.delete(event);
      },
    },
  });
  const { Command } = await import("../native/shell");
  return { Command, request, listeners, publish, writes: () => writes };
}
it("subscribes before spawn, returns the real child API and releases close listeners", async () => {
  const f = await fixture();
  const command = f.Command.create("editor.exe", ["folder with spaces"]);
  const output = vi.fn(),
    closed = vi.fn();
  command.stdout.on("data", output);
  command.once("close", closed);
  const child = await command.spawn();
  expect(child.pid).toBe(123);
  expect(output).toHaveBeenCalledWith("早于 pid 返回的输出");
  await child.write([0, 128, 255]);
  expect(f.writes()).toEqual({ pid: 123, data: [0, 128, 255] });
  await child.kill();
  expect(f.request).toHaveBeenCalledWith("shell.kill", { pid: 123 });
  const event = [...f.listeners.keys()][0];
  f.publish(event, { type: "close", payload: { code: 0, signal: null } });
  expect(closed).toHaveBeenCalledWith({ code: 0, signal: null });
  expect(f.listeners.size).toBe(0);
});
it("releases subscriptions when an editor fails to start", async () => {
  const f = await fixture(true);
  await expect(f.Command.create("missing.exe").spawn()).rejects.toThrow(
    "missing editor"
  );
  expect(f.listeners.size).toBe(0);
});
it("preserves execute arguments, environment, raw output and exit code", async () => {
  const f = await fixture();
  const result = await f.Command.create("editor.exe", ["project"], {
    encoding: "raw",
    cwd: "workspace",
    env: { AIO_TEST: "one" },
  }).execute();
  expect(result).toEqual({
    code: 3,
    signal: null,
    stdout: [0, 128, 255],
    stderr: [],
  });
  expect(f.request).toHaveBeenCalledWith("shell.execute", {
    program: "editor.exe",
    args: ["project"],
    options: { encoding: "raw", cwd: "workspace", env: { AIO_TEST: "one" } },
    sidecar: false,
  });
});
