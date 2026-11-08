// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
let context;
const names = [
  "echo",
  "update",
  "storage",
  "block",
  "crash",
  "privateOnly",
  "largeStorage",
];
export default {
  async activate(c) {
    context = c;
    const counter = (await c.settings.get("counter")) ?? 0;
    await c.settings.set("counter", counter + 1);
    await c.storage.writeText(
      "active.json",
      JSON.stringify({ pid: process.pid, counter: counter + 1 })
    );
  },
  async deactivate() {
    const saved = await context.settings.getAll();
    await context.storage.writeText(
      "deactivated.json",
      JSON.stringify({ pid: process.pid, counter: saved.counter })
    );
  },
  getMetadata() {
    return {
      methods: names.map((name) => ({
        name,
        parameters: [],
        returnType: "object",
        agentCallable: name !== "privateOnly",
      })),
    };
  },
  async echo(args, tools) {
    tools.reportStatus("working", 0.5);
    return {
      pid: process.pid,
      args,
      settings: await context.settings.getAll(),
      environment: context.environment.get(),
      ffmpeg: context.environment.getPath("ffmpeg"),
    };
  },
  async update({ key, value }) {
    await context.settings.set(key, value);
    return { pid: process.pid, settings: await context.settings.getAll() };
  },
  async storage({ method, args }) {
    if (method === "writeBinary") args[1] = Uint8Array.from(args[1]);
    const result = await context.storage[method](...args);
    return result instanceof Uint8Array ? Array.from(result) : result;
  },
  async block() {
    const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    await context.storage.writeText(
      "running.json",
      JSON.stringify({ pid: process.pid, child: child.pid })
    );
    while (true) {
      /* A CPU-bound plugin still has to be physically cancellable. */
    }
  },
  async largeStorage({ size }) {
    const bytes = new Uint8Array(size);
    bytes[0] = 17;
    bytes[size - 1] = 29;
    await context.storage.writeBinary("large.bin", bytes.buffer);
    const saved = await context.storage.readBinary("large.bin");
    return { size: saved.byteLength, first: saved[0], last: saved.at(-1) };
  },
  privateOnly() {
    return 42;
  },
  crash() {
    process.exit(9);
  },
};
