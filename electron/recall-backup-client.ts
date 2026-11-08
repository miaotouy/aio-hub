// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { PrivateHostMethod } from "../src/background-runtime/host/private-methods";
/** Main only retains waiters for orderly host exit. Backup state and files live in Bun. */
export class RecallBackupClient {
  private closing = false;
  private readonly pending = new Set<Promise<unknown>>();
  constructor(
    private readonly call: (
      method: PrivateHostMethod,
      payload: unknown
    ) => Promise<unknown>
  ) {}
  get hasPendingOperations() {
    return this.pending.size > 0;
  }
  run(
    command: string,
    args: Record<string, unknown>,
    owner = 0
  ): Promise<unknown> {
    if (this.closing)
      return Promise.reject(Error("Recall backup is shutting down"));
    const task = this.call("recall.backupRun", { command, args, owner });
    this.pending.add(task);
    const settled = () => {
      this.pending.delete(task);
    };
    void task.then(settled, settled);
    return task;
  }
  async shutdown() {
    this.closing = true;
    await Promise.allSettled(this.pending);
  }
}
