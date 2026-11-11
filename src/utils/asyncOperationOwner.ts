// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { waitForOwnerOperation } from "./waitForOwnerOperation";

/** Cancellation releases observers; disposal retains physical operations until settlement. */
export class AsyncOperationOwner {
  private lifetime = new AbortController();
  private pending = new Set<Promise<unknown>>();
  private stopping?: Promise<void>;
  readonly signal: AbortSignal;

  get isActive(): boolean {
    return this.pending.size > 0;
  }

  constructor(parent?: AbortSignal) {
    this.signal = parent
      ? AbortSignal.any([parent, this.lifetime.signal])
      : this.lifetime.signal;
  }

  run<T>(operation: () => T | Promise<T>): Promise<T> {
    const task = Promise.resolve().then(() => {
      this.signal.throwIfAborted();
      return operation();
    });
    this.pending.add(task);
    void task.then(
      () => this.pending.delete(task),
      () => this.pending.delete(task)
    );
    return task;
  }

  observe<T>(operation: () => T | Promise<T>): Promise<T> {
    try {
      return waitForOwnerOperation(() => this.run(operation), this.signal);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  dispose(): Promise<void> {
    this.lifetime.abort(new DOMException("操作作用域已释放", "AbortError"));
    return (this.stopping ??= (async () => {
      while (this.pending.size) await Promise.allSettled(this.pending);
    })());
  }
}
