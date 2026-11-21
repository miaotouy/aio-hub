// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_MEDIA_CONCURRENCY,
  normalizeMediaConcurrency,
} from "../shared/runtime/media-concurrency";

type Waiter = { start(): void };

/** A shared FIFO slot from provider dispatch through asset import and task cleanup. */
export class MediaTaskQueue {
  private waiting = new Set<Waiter>();
  private running = 0;
  private limit = DEFAULT_MEDIA_CONCURRENCY;
  private pumping = false;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private loadLimit?: () => Promise<unknown>) {}

  acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.waiting.delete(waiter);
        if (!this.waiting.size) clearTimeout(this.timer);
        reject(signal.reason);
      };
      const waiter: Waiter = {
        start: () => {
          this.waiting.delete(waiter);
          signal.removeEventListener("abort", abort);
          this.running++;
          resolve(() => {
            this.running--;
            this.wake();
          });
        },
      };
      this.waiting.add(waiter);
      signal.addEventListener("abort", abort, { once: true });
      this.wake();
    });
  }

  private wake() {
    clearTimeout(this.timer);
    if (this.waiting.size && !this.pumping) void this.pump();
  }

  private async pump() {
    this.pumping = true;
    try {
      if (this.loadLimit) {
        try {
          this.limit = normalizeMediaConcurrency(
            await this.loadLimit(),
            this.limit
          );
        } catch {
          // Settings may be temporarily unreadable while the workbench saves them.
          // Keep the last usable limit and retry while there is still work waiting.
        }
      }
      for (const waiter of this.waiting) {
        if (this.running >= this.limit) break;
        waiter.start();
      }
    } finally {
      this.pumping = false;
      if (this.waiting.size && this.loadLimit)
        this.timer = setTimeout(() => this.wake(), 500);
    }
  }
}
