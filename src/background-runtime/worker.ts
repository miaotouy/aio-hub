import type {
  BackgroundModelHostCapabilities,
  BunHostInitialization,
} from "./host/capabilities";
import { createRustProxyLlmTransport } from "./host/network/rust-proxy-transport";
import { assertRustProxyCapability } from "../llm-apis/transports/rustProxyRequest";
import { BackgroundRuntimeServices } from "./services";
import {
  BACKGROUND_RUNTIME_PROTOCOL_VERSION,
  type BackgroundJsRuntimeRequest,
} from "./protocol";

const RUNTIME_VERSION = "0.15.0-bun-worker";
const HEARTBEAT_INTERVAL_MS = 5_000;
const write = (message: unknown) =>
  process.stdout.write(JSON.stringify(message) + "\n");

const runtimeInfo = {
  runtimeVersion: RUNTIME_VERSION,
  protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
  engine: "bun",
  bunVersion:
    (globalThis as typeof globalThis & { Bun?: { version: string } }).Bun
      ?.version ?? "unknown",
  pid: process.pid,
};

let services: BackgroundRuntimeServices | undefined;
const initialize = (network?: BackgroundModelHostCapabilities) => {
  if (services) throw new Error("后台能力已初始化");
  services = new BackgroundRuntimeServices(
    process.env.AIO_BACKGROUND_DATA_DIR,
    (snapshot) => write({ type: "key-state", snapshot }),
    network
  );
  write({ type: "ready", runtimeVersion: RUNTIME_VERSION });
};
if (process.env.AIO_BACKGROUND_INITIALIZE !== "1") initialize();
const heartbeat = setInterval(
  () => write({ type: "heartbeat", at: Date.now() }),
  HEARTBEAT_INTERVAL_MS
);

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  input += chunk;
  if (input.length > 8 * 1024 * 1024 && !input.includes("\n")) {
    write({
      type: "protocol-error",
      error: {
        code: "FRAME_TOO_LARGE",
        retryable: false,
        message: "Worker request is too large",
      },
    });
    process.exitCode = 1;
    clearInterval(heartbeat);
    process.stdin.pause();
    return;
  }
  let newline = input.indexOf("\n");
  while (newline >= 0) {
    const frame = input.slice(0, newline);
    input = input.slice(newline + 1);
    if (frame) {
      try {
        const message = JSON.parse(frame);
        if (message?.type === "host-initialize") {
          if (
            process.env.AIO_BACKGROUND_INITIALIZE !== "1" ||
            message.protocolVersion !== BACKGROUND_RUNTIME_PROTOCOL_VERSION
          )
            throw new Error("后台初始化协议无效");
          const initialization = message as BunHostInitialization;
          assertRustProxyCapability(initialization.network);
          const capability = {
            port: initialization.network.port,
            token: initialization.network.token,
          };
          initialize({
            createTransport: (scope) =>
              createRustProxyLlmTransport(capability, scope.proxy),
          });
          newline = input.indexOf("\n");
          continue;
        }
        const request = message as BackgroundJsRuntimeRequest;
        if (
          typeof request.id !== "string" ||
          typeof request.method !== "string"
        )
          throw new TypeError("Invalid worker request");
        if (!services) throw new Error("后台宿主能力尚未初始化");
        void services
          .dispatch(request, runtimeInfo)
          .then((response) => write({ type: "response", response }));
      } catch (error) {
        write({
          type: "protocol-error",
          error: {
            code: "INVALID_REQUEST",
            retryable: false,
            message: "后台请求格式无效",
          },
        });
      }
    }
    newline = input.indexOf("\n");
  }
});
process.stdin.on("end", () => {
  void (services?.shutdown() ?? Promise.resolve()).finally(() =>
    clearInterval(heartbeat)
  );
});
