// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { BackendToolRegistry } from "../registry";
import { BackendToolRuntime } from "../runtime";
import type { ToolRuntimeState, ToolRuntimeStorage } from "../storage";
import type { ToolService } from "../types";
import {
  createBackendToolsClient,
  type BackendToolTransport,
} from "../../../shared/runtime/tool-client";
import type { ToolRuntimeRpc } from "../../../shared/runtime/tools";
export class MemoryStorage implements ToolRuntimeStorage {
  value?: ToolRuntimeState;
  fail = false;
  async read() {
    return structuredClone(this.value);
  }
  async write(value: ToolRuntimeState) {
    if (this.fail) throw new Error("disk unavailable");
    this.value = structuredClone(value);
  }
}
export const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
export async function until<T>(
  read: () => T | Promise<T>,
  matches: (value: T) => boolean
): Promise<T> {
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    const value = await read();
    if (matches(value)) return value;
    await new Promise((done) => setTimeout(done, 5));
  }
  throw new Error("Timed out waiting for tool state");
}
export function createToolFixture(...tools: ToolService[]) {
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  const storage = new MemoryStorage();
  const runtime = new BackendToolRuntime(registry, storage);
  const ready = (async () => {
    await registry.register(...tools);
    await runtime.initialize();
  })();
  // In-process transport exercising the same public owner methods as desktop RPC.
  const transport: BackendToolTransport = {
    async call<M extends keyof ToolRuntimeRpc>(
      method: M,
      payload: ToolRuntimeRpc[M]["params"]
    ) {
      await ready;
      const call = async () => {
        switch (method) {
          case "tools.list":
            return registry.list();
          case "tools.submit":
            return runtime.submit(
              payload as ToolRuntimeRpc["tools.submit"]["params"]
            );
          case "tools.submitAgent":
            return runtime.submitAgent(
              payload as ToolRuntimeRpc["tools.submitAgent"]["params"]
            );
          case "tools.getTask": {
            const p = payload as ToolRuntimeRpc["tools.getTask"]["params"];
            return runtime.read(p.taskId, p.cursor);
          }
          case "tools.resolveApproval":
            return runtime.resolveApproval(
              payload as ToolRuntimeRpc["tools.resolveApproval"]["params"]
            );
          case "tools.listTasks":
            return runtime.list();
          case "tools.listApprovals":
            return runtime.listApprovals();
          case "tools.cancel":
            return runtime.cancel(
              (payload as ToolRuntimeRpc["tools.cancel"]["params"]).taskId
            );
          case "tools.getContext": {
            const p = payload as ToolRuntimeRpc["tools.getContext"]["params"];
            return runtime.getContext(p.toolId, p.settings);
          }
          case "tools.getSettings":
            return runtime.getSettings();
          case "tools.saveSettings":
            return runtime.saveSettings(
              payload as ToolRuntimeRpc["tools.saveSettings"]["params"]
            );
          case "tools.query": {
            const p = payload as ToolRuntimeRpc["tools.query"]["params"];
            return runtime.query(p.toolId, p.method, p.args);
          }
          default:
            throw new Error("Unexpected RPC " + method);
        }
      };
      return (await call()) as ToolRuntimeRpc[M]["result"];
    },
  };
  return {
    registry,
    runtime,
    storage,
    ready,
    transport,
    client: createBackendToolsClient(transport),
  };
}
