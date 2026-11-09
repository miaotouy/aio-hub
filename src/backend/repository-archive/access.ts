// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ToolRuntimeError } from "../tools/types";

/** Public domain calls and the complete import lifecycle share one admission boundary. */
export class RepositoryAccessScope {
  private active = 0;
  private restoring = false;
  private stopping = false;
  private waiters = new Set<() => void>();
  private available() {
    if (this.stopping)
      throw new ToolRuntimeError(
        "RUNTIME_STOPPED",
        "业务后台正在退出，请稍后重试"
      );
    if (this.restoring)
      throw new ToolRuntimeError(
        "REPOSITORY_RESTORING",
        "配置归档正在恢复，请等待完成后重试"
      );
  }
  private settled() {
    if (this.active || this.restoring) return;
    for (const release of this.waiters) release();
    this.waiters.clear();
  }
  async run<T>(action: () => T | Promise<T>): Promise<T> {
    this.available();
    this.active++;
    try {
      return await action();
    } finally {
      this.active--;
      this.settled();
    }
  }
  async restore<T>(action: () => T | Promise<T>): Promise<T> {
    this.available();
    if (this.active)
      throw new ToolRuntimeError(
        "REPOSITORY_REQUESTS_ACTIVE",
        "后台仍在处理其他请求，请完成后重试配置恢复"
      );
    this.restoring = true;
    try {
      return await action();
    } finally {
      this.restoring = false;
      this.settled();
    }
  }
  stop() {
    this.stopping = true;
  }
  async drain(): Promise<void> {
    if (!this.active && !this.restoring) return;
    await new Promise<void>((resolve) => this.waiters.add(resolve));
  }
}
