// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import path from "node:path";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import type { UtilityWorker as NativeWorker } from "./utility-worker";
import type { BackgroundHostMessage } from "./background-runtime-protocol";

import { BACKGROUND_RUNTIME_MAX_FRAME_BYTES } from "../src/background-runtime/protocol";

const MAX_FRAME_BYTES = BACKGROUND_RUNTIME_MAX_FRAME_BYTES;
/** Adapts the private JSON-lines pipe to the existing application-owned lifecycle. */
export function spawnBackgroundBun(runtimeDirectory: string): NativeWorker {
  const child = spawn(
    path.join(
      runtimeDirectory,
      process.platform === "win32" ? "bun.exe" : "bun"
    ),
    [path.join(runtimeDirectory, "worker.cjs")],
    {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        AIO_BACKGROUND_HOST: "electron",
        AIO_BACKGROUND_INITIALIZE: "1",
      },
    }
  );
  const worker = new EventEmitter() as NativeWorker;
  Object.defineProperty(worker, "pid", { get: () => child.pid });
  worker.kill = () => child.kill();
  worker.postMessage = (value: unknown) => {
    if (!value || typeof value !== "object")
      throw new Error("后台运行时消息格式无效");
    const message = value as BackgroundHostMessage;
    const frame =
      JSON.stringify(message.type === "request" ? message.request : message) +
      "\n";
    const bytes = Buffer.byteLength(frame);
    if (
      bytes > MAX_FRAME_BYTES ||
      child.stdin.writableLength + bytes > 2 * MAX_FRAME_BYTES
    )
      throw new Error("后台运行时消息过大或发送队列已满");
    if (child.stdin.destroyed || !child.stdin.writable)
      throw new Error("后台运行时连接已关闭");
    child.stdin.write(frame);
  };
  let failed = false;
  const fail = (message = "后台运行时通信异常，请重新启动应用") => {
    if (failed) return;
    failed = true;
    worker.emit("error", new Error(message));
    child.kill();
  };
  child.once("error", () =>
    fail("后台运行时无法启动，请检查应用文件与目录权限后重试")
  );
  child.stdin.on("error", () => fail());
  child.stdout.on("error", () => fail());
  // Provider and storage errors can contain sensitive values. Runtime errors stay on the structured wire.
  child.stderr.resume();
  let input = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (failed) return;
    input += chunk;
    let newline = input.indexOf("\n");
    while (newline >= 0) {
      const frame = input.slice(0, newline);
      input = input.slice(newline + 1);
      if (Buffer.byteLength(frame) > MAX_FRAME_BYTES) {
        fail();
        return;
      }
      if (frame) {
        try {
          const message = JSON.parse(frame);
          if (message?.type === "protocol-error") {
            fail();
            return;
          }
          worker.emit("message", message);
        } catch {
          fail();
          return;
        }
      }
      newline = input.indexOf("\n");
    }
    if (Buffer.byteLength(input) > MAX_FRAME_BYTES) fail();
  });
  child.once("close", (code) => worker.emit("exit", code));
  return worker;
}
