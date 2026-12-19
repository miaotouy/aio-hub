// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Duplex } from "node:stream";
import WebSocket from "ws";

type Fields = Record<string, unknown>;
export type CodexControlRequest = (
  method: string,
  params: Fields
) => Promise<Fields>;
type RequestId = string | number;
interface CodexControlPeer {
  closed: Promise<void>;
  reply: (id: RequestId, result: Fields) => Promise<void>;
}

export class CodexControlError extends Error {}

/** Connect to an existing App Server. The CLI proxy owns only the transport. */
export async function withCodexControl<T>(
  executable: string,
  socketPath: string,
  { cwd, home }: { cwd: string; home: string },
  use: (request: CodexControlRequest, peer: CodexControlPeer) => Promise<T>,
  options?: {
    signal: AbortSignal;
    receive: (message: Fields, peer: CodexControlPeer) => void;
  }
) {
  const proxy = spawn(
    executable,
    ["app-server", "proxy", "--sock", socketPath],
    {
      cwd,
      env: { ...process.env, CODEX_HOME: home },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    }
  );
  const pipe = Duplex.from({ readable: proxy.stdout, writable: proxy.stdin });
  proxy.stderr.resume();
  proxy.on("error", (error) => pipe.destroy(error));
  const transport = Object.assign(pipe, {
    setNoDelay: () => pipe,
    setTimeout: () => pipe,
  });
  const connection = new WebSocket("ws://localhost/", {
    // The HTTP upgrade travels through the proxy pipes, including on Windows.
    createConnection: () => transport,
    handshakeTimeout: 3_000,
    maxPayload: 1024 * 1024,
  });
  // A failed handshake can emit an error while the proxy is closing.
  connection.on("error", () => {});
  const signal = options?.signal ?? AbortSignal.timeout(8_000);
  const stop = () => connection.terminate();
  signal.addEventListener("abort", stop, { once: true });
  const disconnected = new Error("Codex App Server disconnected");
  const closed = new Promise<void>((resolve) =>
    connection.once("close", resolve)
  );
  const send = (frame: Fields) =>
    new Promise<void>((resolve, reject) => {
      if (connection.readyState !== WebSocket.OPEN) return reject(disconnected);
      connection.send(JSON.stringify(frame), (error) =>
        error ? reject(error) : resolve()
      );
    });
  const peer: CodexControlPeer = {
    closed,
    reply: (id, result) => send({ id, result }),
  };
  const pending = new Map<
    number,
    {
      resolve: (result: Fields) => void;
      reject: (error: Error) => void;
    }
  >();
  connection.once("close", () => {
    for (const call of pending.values()) call.reject(disconnected);
  });
  connection.on("message", (frame) => {
    let message;
    try {
      message = JSON.parse(String(frame));
    } catch {
      stop();
      return;
    }
    if (!message || typeof message !== "object") return;
    if (message.method) {
      options?.receive(message, peer);
      return;
    }
    const call = pending.get(message.id);
    if (message.error)
      call?.reject(new CodexControlError(message.error.message));
    else call?.resolve(message.result);
  });
  let nextId = 0;
  const request: CodexControlRequest = async (method, params) => {
    const id = ++nextId;
    const response = new Promise<Fields>((resolve, reject) => {
      pending.set(id, { resolve, reject });
    });
    const timer = setTimeout(() => {
      pending.get(id)?.reject(new Error(`Codex did not answer ${method}`));
    }, 5_000);
    try {
      const [, result] = await Promise.all([
        send({ id, method, params }),
        response,
      ]);
      return result;
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  };
  try {
    signal.throwIfAborted();
    await once(connection, "open", { signal });
    await request("initialize", {
      clientInfo: { name: "aio_hub", version: "1.0" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    await send({ method: "initialized" });
    return await use(request, peer);
  } finally {
    try {
      if (connection.readyState === WebSocket.OPEN) {
        const closed = once(connection, "close", {
          signal: AbortSignal.timeout(250),
        });
        connection.close();
        await closed;
      }
    } catch {
      // A peer may exit before completing the WebSocket close handshake.
    } finally {
      signal.removeEventListener("abort", stop);
      connection.terminate();
      proxy.kill();
    }
  }
}
