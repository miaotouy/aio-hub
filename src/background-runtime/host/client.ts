// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { isNativeArchiveControl } from "../../shared/runtime/native-database-archive";
import type {
  BackgroundHostServices,
  HostServiceMethod,
  HostServiceRequest,
  HostServiceResponse,
} from "./protocol";
import { createKeyExecutionPort } from "../../llm-apis/configuration/keyExecutionPort";

const failure = (code: string, message: string) =>
  Object.assign(new Error(message), { code });
interface Pending {
  resolve(value: unknown): void;
  reject(error: unknown): void;
  cleanup(): void;
}
/** Ordinary waits detach on cancellation; completion-bound native work keeps its waiter until settlement. */
export class BackgroundHostClient {
  private nextId = 0;
  private archiveControls = 0;
  private pending = new Map<number, Pending>();
  private closed = false;
  constructor(
    private send: (message: HostServiceRequest) => void,
    private timeoutMs = 30_000
  ) {}
  call<M extends HostServiceMethod>(
    method: M,
    params: BackgroundHostServices[M]["params"],
    signal?: AbortSignal,
    options?: { waitForCompletion: true }
  ): Promise<BackgroundHostServices[M]["result"]> {
    if (this.closed)
      return Promise.reject(failure("HOST_CLOSED", "后台宿主连接已关闭"));
    if (signal?.aborted) return Promise.reject(signal.reason);
    const control = isNativeArchiveControl(method, params);
    if (
      control
        ? this.archiveControls >= 2
        : this.pending.size >= 32 && method !== "context.browser.cancel"
    )
      return Promise.reject(
        failure("HOST_BUSY", "后台宿主请求较多，请稍后重试")
      );
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const finish = (error: unknown) => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        pending.cleanup();
        reject(error);
      };
      const abort = () => finish(signal!.reason);
      const timer = options?.waitForCompletion
        ? undefined
        : setTimeout(
            () => finish(failure("HOST_TIMEOUT", "后台宿主服务响应超时")),
            this.timeoutMs
          );
      if (control) this.archiveControls++;
      this.pending.set(id, {
        resolve: (value) =>
          resolve(value as BackgroundHostServices[M]["result"]),
        reject,
        cleanup: () => {
          if (control) this.archiveControls--;
          if (timer !== undefined) clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
        },
      });
      if (!options?.waitForCompletion)
        signal?.addEventListener("abort", abort, { once: true });
      try {
        this.send({
          type: "host-request",
          id,
          method,
          params,
        } as HostServiceRequest);
      } catch (error) {
        finish(error);
      }
    });
  }
  receive(message: HostServiceResponse) {
    if (message?.type !== "host-response") return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    pending.cleanup();
    if (message.ok) pending.resolve(message.result);
    else pending.reject(failure(message.error.code, message.error.message));
  }
  close() {
    this.closed = true;
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(failure("HOST_CLOSED", "后台宿主连接已关闭"));
    }
    this.pending.clear();
  }
  /** Compatibility host port for fixtures; production execution uses the Worker owner. */
  readonly keys = createKeyExecutionPort((command) =>
    this.call("llm.keys.execute", command)
  );
}
