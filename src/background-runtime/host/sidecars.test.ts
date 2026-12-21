// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { SidecarEngine } from "./sidecars";

// A real stdio peer. Hold the first request until the next reply has been sent.
const worker = String.raw`
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const write = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
const result = (id, data) => write({ id, type: "result", data });
let held;
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, event, data } = JSON.parse(line);
  if (method === "hold") {
    held = { id, params };
    return;
  }
  if (method === "release") {
    write({ type: "event", event: "status", data: false });
    result(id, params);
    result(held.id, held.params);
    return;
  }
  if (method === "forward") {
    write({ type: "forward", id, target: params.target, method: "echo", params: params.value });
    return;
  }
  if (event === "forward_result") return result(data.id, data);
  if (method === "child") {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore", windowsHide: true,
    });
    return result(id, child.pid);
  }
  if (method === "hang") return;
  if (method === "crash") process.exit(7);
  if (!id) {
    process.stderr.write("diagnostic log\n");
    write({ type: "progress", data: { percent: 50 } });
  }
  result(id, params);
});`;

const events: unknown[] = [];
function createEngine(commandTimeoutMs = 5000) {
  return new SidecarEngine({
    commandTimeoutMs,
    ownedProcessTree: true,
    validateId: String,
    async resolve({ pluginId }) {
      return {
        id: String(pluginId),
        directory: tmpdir(),
        dataDirectory: tmpdir(),
        executable: process.execPath,
        args: ["-e", worker],
      };
    },
    emit: (_owner, _name, payload) => events.push(payload),
  });
}
let engine: SidecarEngine;
afterEach(async () => {
  await engine.shutdown();
  events.length = 0;
});
const start = (pluginId = "source") =>
  engine.run(0, "sidecar_spawn_resident", { pluginId });
async function send(method: string, params: unknown = {}) {
  const reply = await engine.run(0, "sidecar_send_command", {
    pluginId: "source",
    method,
    params,
  });
  return JSON.parse(reply as string).data;
}

it("keeps one-shot Unicode results separate from progress and stderr", async () => {
  engine = createEngine();
  const reply = await engine.run(0, "execute_sidecar", {
    request: {
      plugin_id: "source",
      input: JSON.stringify({ method: "echo", params: "中文 😀" }),
    },
  });
  expect(JSON.parse(reply as string)).toEqual({
    type: "result",
    data: "中文 😀",
  });
  expect(events).toContainEqual(
    expect.objectContaining({ event_type: "progress" })
  );
  expect(events).toContainEqual(
    expect.objectContaining({ event_type: "log", data: "diagnostic log" })
  );
}, 15000);

it("matches out-of-order replies and attributes events and exit to the originating generation", async () => {
  engine = createEngine();
  const generation = await start();
  const replies = await Promise.all([
    send("hold", "first"),
    send("release", "second"),
  ]);
  expect(replies).toEqual(["first", "second"]);
  expect(events).toContainEqual(
    expect.objectContaining({
      plugin_id: "source",
      generation_id: generation,
      event_name: "status",
      data: JSON.stringify({ type: "event", event: "status", data: false }),
    })
  );
  await expect(send("crash")).rejects.toThrow();
  expect(events).toContainEqual(
    expect.objectContaining({
      generation_id: generation,
      event_type: "exit",
    })
  );
  expect(await start()).not.toBe(generation);
  expect(await send("echo", "recovered")).toBe("recovered");
}, 15000);

it("returns the Broker request and target identities for both live and stopped targets", async () => {
  engine = createEngine();
  await Promise.all([start(), start("target")]);
  const forwarded = await send("forward", { target: "target", value: false });
  expect(forwarded).toMatchObject({
    targetId: "target",
    result: false,
    error: null,
  });
  await engine.stopPlugin("target");
  const stopped = await send("forward", { target: "target", value: true });
  expect(stopped).toMatchObject({
    targetId: "target",
    result: null,
    error: expect.any(String),
  });
}, 15000);

async function alive(pid: number) {
  try {
    process.kill(pid, 0);
    if (process.platform !== "linux") return true;
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    return !/^[ZX]/.test(stat.slice(stat.lastIndexOf(")") + 2));
  } catch {
    return false;
  }
}

it("reclaims a timed-out resident and its child before accepting a replacement", async () => {
  engine = createEngine(1200);
  await start();
  const child = await send("child");
  expect(await alive(child)).toBe(true);
  await expect(send("hang")).rejects.toThrow("命令执行超时");
  expect(await alive(child)).toBe(false);
  expect(engine.residentGeneration("source")).toBeUndefined();
}, 15000);

it("drains a queued startup during shutdown without leaving a resident", async () => {
  engine = createEngine();
  const started = start();
  await Promise.all([expect(started).rejects.toThrow(), engine.shutdown()]);
  expect(engine.residentGeneration("source")).toBeUndefined();
  expect(engine.hasPendingOperations).toBe(false);
});
