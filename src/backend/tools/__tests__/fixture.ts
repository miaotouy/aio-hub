// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { BackendToolDiscovery } from "../discovery";
import { BackendToolRegistry } from "../registry";
import { BackendToolRuntime } from "../runtime";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  DEFAULT_TOOL_CALL_CONFIG,
  type ChatAgent,
} from "../../../shared/agents/types";
import type { ToolService } from "../types";
import {
  createBackendToolsClient,
  type BackendToolTransport,
} from "../../../shared/runtime/tool-client";
import type { ToolRuntimeRpc } from "../../../shared/runtime/tools";
import { MemoryStorage } from "./memory-storage";
export { MemoryStorage };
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
  return createToolFixtureWithPolicy(undefined, ...tools);
}
export function createToolFixtureWithPolicy(
  approvalPolicy: import("../approval-policy").ToolApprovalPolicy | undefined,
  ...tools: ToolService[]
) {
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  const storage = new MemoryStorage();
  const agents = new Map<string, ChatAgent>();
  const saveAgent = (values: Partial<ChatAgent> = {}): ChatAgent => {
    const id = values.id ?? "fixture-" + crypto.randomUUID();
    const agent: ChatAgent = {
      id,
      name: "Test Agent",
      profileId: "profile",
      modelId: "model",
      createdAt: "2026-11-07T00:00:00Z",
      parameters: {},
      presetMessages: [],
      greetings: [],
      toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
      ...structuredClone(values),
      repositoryRevision: (agents.get(id)?.repositoryRevision ?? 0) + 1,
    };
    agents.set(id, structuredClone(agent));
    return agent;
  };
  const runtime = new BackendToolRuntime(
    registry,
    storage,
    {
      async get(id) {
        return structuredClone(agents.get(id) ?? null);
      },
    },
    approvalPolicy
  );
  const discovery = new BackendToolDiscovery(
    {
      async get(id) {
        return structuredClone(agents.get(id) ?? null);
      },
    },
    registry,
    runtime
  );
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
          case "tools.describeAgent":
            return discovery.describe(
              payload as ToolRuntimeRpc["tools.describeAgent"]["params"]
            );
          case "tools.list":
            return registry.describe();
          case "tools.submit":
            return runtime.submit(
              payload as ToolRuntimeRpc["tools.submit"]["params"]
            );
          case "tools.submitUser":
            return runtime.submitUser(
              payload as ToolRuntimeRpc["tools.submitUser"]["params"]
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
          case "tools.taskHistory":
            return runtime.history(
              payload as ToolRuntimeRpc["tools.taskHistory"]["params"]
            );
          case "tools.resolveFileRecovery": {
            const p =
              payload as ToolRuntimeRpc["tools.resolveFileRecovery"]["params"];
            return runtime.resolveFileRecovery(p.taskId, p.expectedVersion);
          }
          case "tools.clearTaskResult":
            return runtime.clearTaskResult(
              (payload as ToolRuntimeRpc["tools.clearTaskResult"]["params"])
                .taskId
            );
          case "tools.findTask":
            return runtime.findTask(
              (payload as ToolRuntimeRpc["tools.findTask"]["params"])
                .operationId
            );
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
          case "tools.getToolSettings":
            return runtime.getToolSettings(
              (payload as ToolRuntimeRpc["tools.getToolSettings"]["params"])
                .toolId
            );
          case "tools.saveToolSettings":
            return runtime.saveToolSettings(
              payload as ToolRuntimeRpc["tools.saveToolSettings"]["params"]
            );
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
    agents,
    discovery,
    saveAgent,
    registry,
    runtime,
    storage,
    ready,
    transport,
    client: createBackendToolsClient(transport),
  };
}
