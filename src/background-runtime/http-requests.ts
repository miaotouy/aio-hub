// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { RepositoryOwnerScope } from "../shared/runtime/repository-owner";
import { ChannelInputAssets } from "./channel-input-assets";
import { CHANNEL_OUTPUT_MAX_BYTES } from "./channel-output-protocol";
import { ChannelTaskError } from "./channel-tasks";
import { HttpRequests } from "./host/network/http";
import { llmHttpFetch } from "./host/network/node-fetch";
import type { HttpResponseInfo } from "./host/network/types";
import type {
  BackgroundHttpOptions,
  BackgroundHttpPoll,
} from "./http-protocol";

type Entry = {
  info?: HttpResponseInfo;
  headersSent: boolean;
  reading: boolean;
  result?: BackgroundHttpPoll;
  timer?: ReturnType<typeof setTimeout>;
};
/** Ephemeral fetches for Renderer consumers. Every poll returns immediately so
 * Tauri can admit cancellation while upstream headers or stream bytes are pending. */
export class BackgroundHttpRequests {
  private service: HttpRequests;
  private pending = new Set<Promise<unknown>>();
  private archive = new RepositoryOwnerScope(
    () => this.entries.size > 0 || this.pending.size > 0,
    "REPOSITORY_NETWORK_ACTIVE",
    "请先完成或停止网络请求，再导入配置"
  );
  withRepositoryRestore<T>(action: () => Promise<T>) {
    return this.archive.restore(action);
  }
  private track<T>(task: Promise<T>): Promise<T> {
    this.pending.add(task);
    void task.then(
      () => this.pending.delete(task),
      () => this.pending.delete(task)
    );
    return task;
  }
  private entries = new Map<string, Entry>();
  private inputs = new ChannelInputAssets(
    CHANNEL_OUTPUT_MAX_BYTES,
    128 * 1024 * 1024,
    8
  );
  constructor(resolveProxy: (url: string) => Promise<string>) {
    this.service = new HttpRequests((url, init, options) =>
      llmHttpFetch(url, init, options.llm!, resolveProxy)
    );
  }
  private touch(id: string, entry: Entry) {
    clearTimeout(entry.timer);
    // A closed Renderer releases its sockets even if no further RPC arrives.
    entry.timer = setTimeout(() => this.cancel(id), 60_000);
    entry.timer.unref();
  }
  private cancel(id: string) {
    const entry = this.entries.get(id);
    if (entry) clearTimeout(entry.timer);
    this.entries.delete(id);
    this.service.cancel(1, id);
  }
  private failed(error: unknown): BackgroundHttpPoll {
    const code =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "";
    return {
      state: "error",
      code: [
        "ABORT_ERR",
        "ETIMEDOUT",
        "ENOTFOUND",
        "ECONNREFUSED",
        "ECONNRESET",
        "CERT_HAS_EXPIRED",
        "DEPTH_ZERO_SELF_SIGNED_CERT",
        "ERR_TLS_CERT_ALTNAME_INVALID",
      ].includes(code)
        ? code
        : "NETWORK_FAILED",
      message: "上游网络请求失败，请检查服务地址、文件、代理与证书配置后重试",
    };
  }
  call(method: string, payload: unknown): unknown {
    const input = payload as {
      id?: unknown;
      inputId?: string;
      options?: BackgroundHttpOptions;
      byteLength?: number;
      offset?: number;
      base64?: string;
    } | null;
    if (
      !input ||
      typeof input.id !== "string" ||
      !/^[a-zA-Z0-9-]{1,80}$/.test(input.id)
    )
      throw new TypeError("网络请求标识无效");
    const id = input.id;
    const ref = { ownerId: "network", requestId: id };
    switch (method) {
      case "network.prepare":
        this.archive.assertAvailable();
        return this.inputs.prepare(ref, input.byteLength);
      case "network.write":
        return this.inputs.write(
          ref,
          input.inputId,
          input.offset,
          input.base64
        );
      case "network.cancel":
        if (input.inputId) this.inputs.release(ref, input.inputId);
        this.cancel(id);
        return { cancelled: true };
      case "network.start": {
        this.archive.assertAvailable();
        if (this.entries.has(id)) throw new TypeError("网络请求标识已占用");
        if (this.entries.size >= 32)
          throw new TypeError("并行网络请求过多，请稍后重试");
        const options = input.inputId
          ? (this.inputs.take(ref, input.inputId) as BackgroundHttpOptions)
          : input.options;
        if (
          !options ||
          !options.llm ||
          typeof options.url !== "string" ||
          !Array.isArray(options.headers)
        )
          throw new TypeError("网络请求参数无效");
        if (
          options.bodyBase64 !== undefined &&
          (typeof options.bodyBase64 !== "string" ||
            options.bodyBase64.length > CHANNEL_OUTPUT_MAX_BYTES)
        )
          throw new TypeError("请求内容过大或格式无效");
        const body =
          options.bodyBase64 === undefined
            ? undefined
            : Buffer.from(options.bodyBase64, "base64");
        if (body && body.toString("base64") !== options.bodyBase64)
          throw new TypeError("请求内容格式无效");
        const entry: Entry = {
          headersSent: false,
          reading: false,
        };
        this.entries.set(id, entry);
        this.touch(id, entry);
        void this.track(this.service.start(1, id, { ...options, body })).then(
          (info) => {
            entry.info = info;
          },
          (error) => {
            entry.result = this.failed(error);
          }
        );
        return { started: true };
      }
      case "network.poll": {
        const entry = this.entries.get(id);
        if (!entry)
          throw new ChannelTaskError(
            "NETWORK_RELEASED",
            "网络响应已释放，请重新发起请求"
          );
        this.touch(id, entry);
        if (entry.result) {
          const result = entry.result;
          entry.result = undefined;
          if (
            result.state === "error" ||
            (result.state === "chunk" && result.done)
          )
            this.cancel(id);
          return result;
        }
        if (!entry.info) return { state: "pending" };
        if (!entry.headersSent) {
          entry.headersSent = true;
          if (!entry.info.hasBody) this.cancel(id);
          return { state: "headers", response: entry.info };
        }
        if (!entry.reading) {
          entry.reading = true;
          void this.track(this.service.read(1, id))
            .then(
              (chunk) => {
                entry.result = {
                  state: "chunk",
                  done: chunk.done,
                  base64: chunk.value
                    ? Buffer.from(chunk.value).toString("base64")
                    : "",
                };
              },
              (error) => {
                entry.result = this.failed(error);
              }
            )
            .finally(() => {
              entry.reading = false;
            });
        }
        return { state: "pending" };
      }
      default:
        throw new TypeError("网络操作无效");
    }
  }
  shutdown() {
    for (const id of this.entries.keys()) this.cancel(id);
    this.inputs.clear();
    return Promise.allSettled(this.pending).then(() => {});
  }
}
