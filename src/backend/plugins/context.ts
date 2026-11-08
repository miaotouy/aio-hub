// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { assertArguments, assertJson } from "../tools/types";
import type { JsonValue, ToolArguments } from "../../shared/runtime/tools";
import type { PluginSettingsSnapshot } from "../../shared/runtime/plugins";
import { PluginManagement } from "./management";
import { pluginError } from "./catalog";
/** Per-generation context operations are drained with the owning plugin process. */
export class BackendPluginContext {
  private pending = new Set<Promise<unknown>>();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  constructor(
    private id: string,
    private management: PluginManagement,
    private saved: (value: PluginSettingsSnapshot) => void
  ) {}
  run(
    method: string,
    args: ToolArguments
  ): Promise<{ value: JsonValue; missing?: boolean }> {
    if (this.closed)
      pluginError("PLUGIN_CONTEXT_STOPPED", "插件上下文已关闭，请重试");
    assertArguments(args);
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        const value = await this.execute(method, args);
        if (value === undefined) return { value: null, missing: true };
        assertJson(value);
        return { value };
      });
    this.queue = task;
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task)).catch(() => {});
    return task;
  }
  private async execute(method: string, args: ToolArguments): Promise<unknown> {
    if (method.startsWith("settings.")) {
      const settings = await this.management.readSettings(this.id);
      if (method === "settings.getAll") return settings.values;
      if (
        typeof args.key !== "string" ||
        !args.key ||
        ["__proto__", "constructor", "prototype"].includes(args.key)
      )
        pluginError("INVALID_ARGUMENTS", "插件配置键无效");
      if (method === "settings.get")
        return Object.prototype.hasOwnProperty.call(settings.values, args.key)
          ? settings.values[args.key]
          : undefined;
      if (method === "settings.set") {
        await this.management.saveSettings(
          {
            id: this.id,
            operationId: randomUUID(),
            expectedRevision: settings.revision,
            schemaRevision: settings.schemaRevision,
            values: { [args.key]: args.value },
          },
          this.saved
        );
        return null;
      }
    }
    pluginError("INVALID_ARGUMENTS", "插件上下文方法或参数无效");
  }
  async idle() {
    await Promise.allSettled(this.pending);
  }
  async close() {
    this.closed = true;
    await this.idle();
  }
}
