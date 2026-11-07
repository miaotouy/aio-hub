// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { ToolCleanupError } from "./types";
import type { ToolLogger, ToolServiceScope } from "./types";
/** Reverse-order teardown also handles partially initialized services. */
export class ServiceScope implements ToolServiceScope {
  private controller = new AbortController();
  private disposers: (() => void | Promise<void>)[] = [];
  private closing?: Promise<void>;
  readonly signal = this.controller.signal;
  constructor(readonly logger: ToolLogger) {}
  defer(dispose: () => void | Promise<void>) {
    this.signal.throwIfAborted();
    this.disposers.push(dispose);
  }
  dispose(): Promise<void> {
    if (this.closing) return this.closing;
    this.controller.abort(new Error("工具已停止"));
    this.closing = (async () => {
      const errors: unknown[] = [];
      for (const dispose of this.disposers.splice(0).reverse()) {
        try {
          await dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new ToolCleanupError(errors, "工具资源清理失败");
    })();
    return this.closing;
  }
}
