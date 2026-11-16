// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import type {
  InspectorConfig,
  InspectorStatus,
} from "../src/tools/llm-inspector/types/config";
import type {
  RequestRecord,
  ResponseRecord,
} from "../src/tools/llm-inspector/types/records";

const CAPTURE_BYTES = 10 * 1024 * 1024;
const REQUEST_BYTES = 64 * 1024 * 1024;
const HOP_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
]);
function headersForForwarding(input: Headers): Headers {
  const headers = new Headers(input);
  for (const name of (headers.get("connection") ?? "").split(","))
    if (name.trim()) headers.delete(name.trim());
  for (const name of HOP_HEADERS) headers.delete(name);
  return headers;
}
function targetUrl(value: unknown): string {
  if (typeof value !== "string") throw new Error("请填写目标地址");
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("目标地址需为 HTTP/HTTPS 服务地址");
  return url.href.replace(/\/$/, "");
}
function validate(value: unknown): InspectorConfig {
  const config = value as InspectorConfig;
  if (
    !config ||
    !Number.isInteger(config.port) ||
    config.port < 1 ||
    config.port > 65535
  )
    throw new Error("端口需为 1–65535 的整数");
  const target = targetUrl(config.target_url);
  const rules = config.header_override_rules ?? [];
  if (!Array.isArray(rules)) throw new Error("请求头覆盖规则无效");
  for (const rule of rules) {
    if (
      !rule ||
      typeof rule.enabled !== "boolean" ||
      typeof rule.key !== "string" ||
      typeof rule.value !== "string"
    )
      throw new Error("请求头覆盖规则无效");
    if (rule.enabled && rule.key && rule.value) {
      http.validateHeaderName(rule.key);
      http.validateHeaderValue(rule.key, rule.value);
      if (HOP_HEADERS.has(rule.key.toLowerCase()))
        throw new Error("请使用业务请求头覆盖规则");
    }
  }
  return {
    ...config,
    target_url: target,
    header_override_rules: rules.map((rule) => ({
      ...rule,
    })),
  };
}
function displayBody(bytes: Buffer): string | undefined {
  if (!bytes.length) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "[Binary data - base64 encoded]: " + bytes.toString("base64");
  }
}
export interface InspectorHost {
  fetch(url: string, init: RequestInit): Promise<Response>;
  emit(owner: number, event: string, payload: unknown): unknown;
}
/** One app-level listener; only Inspector observers receive captured request bodies. */
export class LlmInspector {
  private server?: http.Server;
  private config?: InspectorConfig;
  private observers = new Set<number>();
  private active = new Set<AbortController>();
  private transition: Promise<unknown> = Promise.resolve();
  constructor(private host: InspectorHost) {}
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const next = this.transition.then(action);
    this.transition = next.catch(() => {});
    return next;
  }
  private publish(event: string, payload: unknown) {
    for (const owner of this.observers) this.host.emit(owner, event, payload);
  }
  async run(
    owner: number,
    command: string,
    args: Record<string, unknown>
  ): Promise<unknown> {
    return this.serialize(async () => {
      switch (command) {
        case "start_llm_inspector": {
          if (this.server) throw new Error("代理服务已在运行");
          const config = validate(args.config);
          const server = http.createServer((req, res) => {
            void this.handle(req, res);
          });
          this.server = server;
          this.config = config;
          try {
            // Windows permits a wildcard listener alongside an occupied loopback
            // address; the advertised localhost URL would still reach the other service.
            if (process.platform === "win32") {
              const probe = http.createServer();
              await new Promise<void>((resolve, reject) => {
                probe.once("error", reject);
                probe.listen(config.port, "127.0.0.1", () =>
                  probe.close(() => resolve())
                );
              });
            }
            await new Promise<void>((resolve, reject) => {
              server.once("error", reject);
              server.listen(config.port, "0.0.0.0", () => {
                server.off("error", reject);
                resolve();
              });
            });
          } catch (error) {
            this.server = undefined;
            this.config = undefined;
            if ((error as NodeJS.ErrnoException).code === "EADDRINUSE")
              throw new Error("端口已被占用，请选择其他端口");
            throw error;
          }
          this.observers.add(owner);
          return "代理服务已启动";
        }
        case "stop_llm_inspector":
          if (!this.server) throw new Error("代理服务未运行");
          await this.stop();
          return "代理服务已停止";
        case "get_inspector_status":
          if (this.server) this.observers.add(owner);
          return {
            is_running: Boolean(this.server),
            port: this.config?.port ?? 0,
            target_url: this.config?.target_url ?? "",
          } satisfies InspectorStatus;
        case "update_inspector_target":
          if (!this.config) throw new Error("检查器服务未运行");
          this.config = {
            ...this.config,
            target_url: targetUrl(args.targetUrl),
          };
          return "目标地址已更新为: " + this.config.target_url;
        default:
          throw new Error("未知检查器命令");
      }
    });
  }
  private async handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-methods", "*");
    res.setHeader("access-control-allow-headers", "*");
    res.setHeader("access-control-expose-headers", "*");
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    const config = this.config;
    if (!config) {
      res.writeHead(503).end();
      return;
    }
    const service = this.server;
    const publish = (event: string, payload: unknown) => {
      if (this.server === service) this.publish(event, payload);
    };
    const controller = new AbortController();
    this.active.add(controller);
    const disconnected = () => {
      if (!res.writableFinished) controller.abort(new Error("客户端已断开"));
    };
    res.once("close", disconnected);
    const started = performance.now(),
      id = crypto.randomUUID();
    let streaming = false,
      recorded = false;
    const captured: Buffer[] = [];
    let captureSize = 0,
      responseSize = 0;
    let responseHeaders: Record<string, string> = {},
      status = 502;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const chunks: Buffer[] = [];
      let requestSize = 0;
      for await (const chunk of req) {
        requestSize += chunk.length;
        if (requestSize > REQUEST_BYTES) {
          res.writeHead(413).end("请求体超过 64 MiB");
          return;
        }
        chunks.push(chunk);
      }
      controller.signal.throwIfAborted();
      const body = Buffer.concat(chunks);
      const incoming = new Headers();
      for (let i = 0; i < req.rawHeaders.length; i += 2)
        incoming.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
      const suffix = new URL(req.url ?? "/", "http://localhost");
      const url = config.target_url + suffix.pathname + suffix.search;
      const request: RequestRecord = {
        id,
        timestamp: Date.now(),
        method: req.method ?? "GET",
        url,
        headers: Object.fromEntries(incoming),
        body: displayBody(body),
        request_size: requestSize,
      };
      publish("inspector-request", request);
      recorded = true;
      const headers = headersForForwarding(incoming);
      for (const rule of config.header_override_rules)
        if (rule.enabled && rule.key && rule.value)
          headers.set(rule.key, rule.value);
      const response = await this.host.fetch(url, {
        method: req.method,
        headers,
        body: body.length ? (new Uint8Array(body) as BodyInit) : undefined,
        signal: controller.signal,
        redirect: "manual",
      });
      status = response.status;
      const outgoing = headersForForwarding(response.headers);
      responseHeaders = Object.fromEntries(outgoing);
      for (const [name, value] of outgoing) res.setHeader(name, value);
      const cookies = response.headers.getSetCookie();
      if (cookies.length) res.setHeader("set-cookie", cookies);
      res.statusCode = status;
      streaming = /text\/event-stream/i.test(
        response.headers.get("content-type") ?? ""
      );
      const decoder = new TextDecoder();
      if (streaming) {
        res.flushHeaders();
        publish("inspector-stream-update", {
          id,
          chunk: "",
          is_complete: false,
        });
      }
      reader = response.body?.getReader();
      while (reader) {
        const next = await reader.read();
        if (next.done) break;
        const bytes = Buffer.from(next.value);
        responseSize += bytes.length;
        if (captureSize < CAPTURE_BYTES) {
          const part = bytes.subarray(0, CAPTURE_BYTES - captureSize);
          captured.push(part);
          captureSize += part.length;
        }
        if (streaming) {
          const text = decoder.decode(bytes, { stream: true });
          if (text)
            publish("inspector-stream-update", {
              id,
              chunk: text,
              is_complete: false,
            });
        }
        if (!res.write(bytes))
          await once(res, "drain", { signal: controller.signal });
      }
      if (streaming) {
        const text = decoder.decode();
        if (text)
          publish("inspector-stream-update", {
            id,
            chunk: text,
            is_complete: false,
          });
      }
      res.end();
      const record: ResponseRecord = {
        id,
        timestamp: Date.now(),
        status,
        headers: responseHeaders,
        body: displayBody(Buffer.concat(captured)),
        response_size: responseSize,
        duration_ms: Math.round(performance.now() - started),
      };
      publish("inspector-response", record);
    } catch (error) {
      const message = controller.signal.aborted
        ? "代理请求已取消"
        : "代理请求失败: " +
          (error instanceof Error ? error.message : String(error));
      if (recorded)
        publish("inspector-response", {
          id,
          timestamp: Date.now(),
          status: 502,
          headers: responseHeaders,
          body: message,
          response_size: responseSize,
          duration_ms: Math.round(performance.now() - started),
        } satisfies ResponseRecord);
      if (!res.headersSent && !res.destroyed) res.writeHead(502).end(message);
      else res.destroy();
    } finally {
      if (streaming)
        publish("inspector-stream-update", {
          id,
          chunk: "",
          is_complete: true,
        });
      await reader?.cancel().catch(() => {});
      res.off("close", disconnected);
      this.active.delete(controller);
    }
  }
  disposeOwner(owner: number) {
    this.observers.delete(owner);
  }
  private async stop() {
    const server = this.server;
    this.server = undefined;
    this.config = undefined;
    for (const controller of this.active)
      controller.abort(new Error("代理服务已停止"));
    if (server)
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    this.observers.clear();
  }
  shutdown() {
    return this.serialize(() => this.stop());
  }
}
