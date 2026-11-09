// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, vi } from "vitest";
import { BackendToolRegistry } from "../registry";
import { BackendToolRuntime } from "../runtime";
import type { ToolRuntimeState } from "../storage";
import type { ToolCallContext, ToolLogger, ToolService } from "../types";
import { createBuiltinTools } from "../builtins";
const logger: ToolLogger = { debug() {}, info() {}, warn() {}, error() {} };
const context = (): ToolCallContext => ({
  signal: new AbortController().signal,
  taskId: crypto.randomUUID(),
  settings: {},
  reportProgress() {},
  async requestApproval() {
    throw new Error("Approval requires a task");
  },
});
const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
import { MemoryStorage } from "./memory-storage";
function service(id: string, extra: Partial<ToolService> = {}): ToolService {
  return {
    id,
    name: id,
    methods: [
      {
        metadata: {
          name: "echo",
          agentCallable: true,
          parameters: [],
          returnType: "object",
        },
        invoke: (args) => args,
      },
    ],
    ...extra,
  };
}
async function settled(runtime: BackendToolRuntime, id: string) {
  for (let retry = 0; retry < 100; retry++) {
    const task = (await runtime.read(id)).snapshot;
    if (
      ["completed", "failed", "cancelled", "interrupted"].includes(task.status)
    )
      return task;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error("task did not settle");
}

describe("backend tool registry", () => {
  it("starts dependency services once and releases factory resources after service scopes", async () => {
    const events: string[] = [];
    const registry = new BackendToolRegistry(logger);
    await registry.registerFactory({
      id: "bundle",
      create(scope) {
        scope.defer(() => {
          events.push("factory");
        });
        return [
          service("dependent", {
            dependencies: ["base"],
            initialize(scope) {
              events.push("dependent+");
              scope.defer(() => {
                events.push("dependent-");
              });
            },
          }),
          service("base", {
            initialize(scope) {
              events.push("base+");
              scope.defer(() => {
                events.push("base-");
              });
            },
          }),
        ];
      },
    });
    expect(events).toEqual([]);
    await registry.configureAvailability({});
    expect(events).toEqual(["base+", "dependent+"]);
    await registry.unregisterFactory("bundle");
    expect(events).toEqual([
      "base+",
      "dependent+",
      "dependent-",
      "base-",
      "factory",
    ]);
    expect(registry.list()).toEqual([]);
    await registry.shutdown();
  });
  it("rolls back a factory that fails during initialization without losing existing services", async () => {
    const cleanup = vi.fn();
    const registry = new BackendToolRegistry(logger);
    await registry.register(service("existing"));
    await registry.configureAvailability({});
    await expect(
      registry.registerFactory({
        id: "broken",
        create(scope) {
          scope.defer(cleanup);
          return [
            service("broken", {
              initialize(scope) {
                scope.defer(cleanup);
                throw new Error("initialization failed");
              },
            }),
          ];
        },
      })
    ).rejects.toThrow("initialization failed");
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(
      await registry.execute("existing", "echo", { ok: true }, context())
    ).toEqual({ ok: true });
    expect(registry.list().map((tool) => tool.id)).toEqual(["existing"]);
    await registry.shutdown();
  });
  it("aborts an active method before releasing its service resources", async () => {
    const entered = deferred();
    const events: string[] = [];
    const registry = new BackendToolRegistry(logger);
    await registry.register(
      service("slow", {
        initialize(scope) {
          scope.defer(() => {
            events.push("dispose");
          });
        },
        methods: [
          {
            metadata: { name: "wait", parameters: [], returnType: "string" },
            async invoke(_args, context) {
              entered.resolve();
              await new Promise((resolve) =>
                context.signal.addEventListener(
                  "abort",
                  () => {
                    events.push("abort");
                    resolve(undefined);
                  },
                  { once: true }
                )
              );
              events.push("return");
              return "late";
            },
          },
        ],
      })
    );
    await registry.configureAvailability({});
    const execution = registry.execute("slow", "wait", {}, context());
    const outcome = expect(execution).rejects.toThrow();
    await entered.promise;
    await registry.configureAvailability({ slow: { enabled: false } });
    await outcome;
    expect(events).toEqual(["abort", "return", "dispose"]);
    expect(registry.list()[0].enabled).toBe(false);
    await registry.shutdown();
  });
  it("dispatches only declared methods and enforces agentCallable for agent callers", async () => {
    const registry = new BackendToolRegistry(logger);
    await registry.register(
      service("tool", {
        methods: [
          {
            metadata: {
              name: "userOnly",
              parameters: [],
              returnType: "boolean",
            },
            invoke: () => true,
          },
        ],
      })
    );
    await registry.configureAvailability({});
    await expect(
      registry.execute("tool", "constructor", {}, context())
    ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
    await expect(
      registry.execute("tool", "userOnly", {}, context(), "agent")
    ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
    expect(await registry.execute("tool", "userOnly", {}, context())).toBe(
      true
    );
    await registry.shutdown();
  });
});

describe("backend task ownership", () => {
  it("persists admission and returns the same task for a retried operation without executing twice", async () => {
    const storage = new MemoryStorage(),
      registry = new BackendToolRegistry(logger),
      entered = deferred(),
      release = deferred();
    let executions = 0;
    await registry.register(
      service("slow", {
        methods: [
          {
            metadata: { name: "run", parameters: [], returnType: "string" },
            async invoke() {
              executions++;
              entered.resolve();
              await release.promise;
              return "done";
            },
          },
        ],
      })
    );
    const runtime = new BackendToolRuntime(registry, storage);
    const command = {
      operationId: "operation",
      toolId: "slow",
      method: "run",
      args: { a: 1, b: 2 },
    };
    const receipt = await runtime.submit(command);
    await entered.promise;
    expect(storage.value?.tasks[0].snapshot.id).toBe(receipt.id);
    const repeated = await runtime.submit({ ...command, args: { b: 2, a: 1 } });
    expect(repeated.id).toBe(receipt.id);
    expect(executions).toBe(1);
    await expect(
      runtime.submit({ ...command, args: { a: 3 } })
    ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
    // A new observer can use the accepted task without retaining the original caller.
    expect((await runtime.read(receipt.id)).snapshot.status).toBe("running");
    release.resolve();
    expect((await settled(runtime, receipt.id)).result).toBe("done");
    await runtime.shutdown();
  });
  it("does not dispatch a command whose admission cannot be saved", async () => {
    const storage = new MemoryStorage(),
      registry = new BackendToolRegistry(logger),
      invoke = vi.fn(() => true);
    await registry.register(
      service("tool", {
        methods: [
          {
            metadata: { name: "run", parameters: [], returnType: "boolean" },
            invoke,
          },
        ],
      })
    );
    const runtime = new BackendToolRuntime(registry, storage);
    await runtime.initialize();
    storage.fail = true;
    await expect(
      runtime.submit({
        operationId: "disk",
        toolId: "tool",
        method: "run",
        args: {},
      })
    ).rejects.toThrow("disk unavailable");
    expect(invoke).not.toHaveBeenCalled();
    expect(await runtime.list()).toEqual([]);
    storage.fail = false;
    await runtime.shutdown();
  });
  it("keeps explicit cancellation terminal when a running method returns a late result", async () => {
    const registry = new BackendToolRegistry(logger),
      entered = deferred(),
      release = deferred();
    await registry.register(
      service("slow", {
        methods: [
          {
            metadata: { name: "run", parameters: [], returnType: "string" },
            async invoke() {
              entered.resolve();
              await release.promise;
              return "late";
            },
          },
        ],
      })
    );
    const runtime = new BackendToolRuntime(registry, new MemoryStorage());
    const task = await runtime.submit({
      operationId: "cancel",
      toolId: "slow",
      method: "run",
      args: {},
    });
    await entered.promise;
    expect((await runtime.cancel(task.id)).status).toBe("cancelled");
    release.resolve();
    await runtime.shutdown();
    expect((await runtime.read(task.id)).snapshot).toMatchObject({
      status: "cancelled",
    });
    expect((await runtime.read(task.id)).snapshot.result).toBeUndefined();
  });
  it.each(["running", "waitingApproval"] as const)(
    "recovers %s tasks as interrupted and never replays their side effects",
    async (status) => {
      const storage = new MemoryStorage(),
        registry = new BackendToolRegistry(logger);
      await registry.register(service("tool"));
      const first = new BackendToolRuntime(registry, storage);
      const command = {
        operationId: "recover",
        toolId: "tool",
        method: "echo",
        args: { ok: true },
      };
      const task = await first.submit(command);
      await settled(first, task.id);
      await first.shutdown();
      storage.value!.tasks[0].snapshot.status = status;
      if (status === "waitingApproval")
        storage.value!.tasks[0].snapshot.approval = {
          id: "before-restart",
          title: "Confirm",
          details: {},
          requestedAt: Date.now(),
          status: "pending",
        };
      delete storage.value!.tasks[0].snapshot.result;
      const restoredRegistry = new BackendToolRegistry(logger);
      const invoke = vi.fn(() => true);
      await restoredRegistry.register(
        service("tool", {
          methods: [
            {
              metadata: { name: "echo", parameters: [], returnType: "boolean" },
              invoke,
            },
          ],
        })
      );
      const restored = new BackendToolRuntime(restoredRegistry, storage);
      const receipt = await restored.submit(command);
      expect(receipt).toMatchObject({ id: task.id, status: "interrupted" });
      if (status === "waitingApproval") {
        expect(receipt.approval?.status).toBe("expired");
        await expect(
          restored.resolveApproval({
            taskId: task.id,
            approvalId: "before-restart",
            decision: "approve",
          })
        ).rejects.toMatchObject({ code: "APPROVAL_CONFLICT" });
      }
      expect(invoke).not.toHaveBeenCalled();
      expect(
        (
          await restored.read(task.id, {
            generation: first.generation,
            sequence: 1,
          })
        ).resetRequired
      ).toBe(true);
      await restored.shutdown();
    }
  );
  it("rejects a stale settings revision and keeps UI queries out of the task journal", async () => {
    const registry = new BackendToolRegistry(logger),
      storage = new MemoryStorage();
    await registry.register(
      ...createBuiltinTools({
        async readText() {
          return '{"ok":true}';
        },
      })
    );
    await registry.configureAvailability({});
    const runtime = new BackendToolRuntime(registry, storage);
    expect(
      await runtime.query("json-formatter", "format", { text: '{"a":1}' })
    ).toMatchObject({ success: true, parsed: { a: 1 } });
    expect(await runtime.list()).toEqual([]);
    const settings = await runtime.getSettings();
    await runtime.saveSettings({
      ...settings,
      tools: { "json-formatter": { enabled: false, settings: {} } },
    });
    await expect(runtime.saveSettings(settings)).rejects.toMatchObject({
      code: "VERSION_CONFLICT",
    });
    await expect(
      runtime.query("json-formatter", "format", { text: "{}" })
    ).rejects.toMatchObject({ code: "TOOL_DISABLED" });
    await runtime.shutdown();
  });
});

describe("builtin services", () => {
  it("shares formatting and filtering behavior between UI queries and declared Agent methods", async () => {
    const registry = new BackendToolRegistry(logger),
      readText = vi.fn(
        async () => '{"items":[{"active":true},{"active":false}]}'
      );
    await registry.register(...createBuiltinTools({ readText }));
    await registry.configureAvailability({});
    const user = await registry.query(
      "json-formatter",
      "format",
      { text: '{"a":1}' },
      context()
    );
    const agent = await registry.execute(
      "json-formatter",
      "formatJson",
      { text: '{"a":1}' },
      context(),
      "agent"
    );
    expect(agent).toBe((user as { formatted: string }).formatted);
    const result = await registry.execute(
      "data-filter",
      "applyFilter",
      {
        path: "data.json",
        dataPath: "items",
        conditions: '[{"key":"active","operator":"eq","value":true}]',
      },
      context(),
      "agent"
    );
    expect(readText).toHaveBeenCalledTimes(1);
    expect(result).toContain('"active": true');
    const patch = await registry.execute(
      "text-diff",
      "generatePatch",
      { oldText: "a\nb\n", newText: "a\nc\n", context: "0" },
      context(),
      "agent"
    );
    expect(patch).toContain("-b");
    expect(patch).toContain("+c");
    await registry.shutdown();
  });
  it("blocks renderer-era custom expressions from acquiring backend process privileges", async () => {
    const registry = new BackendToolRegistry(logger);
    await registry.register(
      ...createBuiltinTools({
        async readText() {
          return "";
        },
      })
    );
    await registry.configureAvailability({});
    await expect(
      registry.query(
        "data-filter",
        "filter",
        {
          data: [1],
          options: {
            conditions: [
              { key: "x", operator: "custom", customScript: "process.exit()" },
            ],
          },
        },
        context()
      )
    ).rejects.toMatchObject({ code: "SCRIPT_RUNTIME_PENDING" });
    await registry.shutdown();
  });
});

it("keeps an accepted task alive after its observing client aborts", async () => {
  const { createBackendToolsClient } =
    await import("../../../shared/runtime/tool-client");
  const registry = new BackendToolRegistry(logger),
    runtime = new BackendToolRuntime(registry, new MemoryStorage()),
    entered = deferred(),
    release = deferred();
  await registry.register(
    service("slow", {
      methods: [
        {
          metadata: { name: "run", parameters: [], returnType: "string" },
          async invoke() {
            entered.resolve();
            await release.promise;
            return "survived";
          },
        },
      ],
    })
  );
  let cancellations = 0;
  const transport = {
    async call(method: string, payload: any): Promise<any> {
      if (method === "tools.submit") return runtime.submit(payload);
      if (method === "tools.getTask")
        return runtime.read(payload.taskId, payload.cursor);
      if (method === "tools.listTasks") return runtime.list();
      if (method === "tools.cancel") {
        cancellations++;
        return runtime.cancel(payload.taskId);
      }
      throw new Error("unexpected method");
    },
  };
  const client = createBackendToolsClient(transport),
    observer = new AbortController();
  const observed = client.execute(
    "slow",
    "run",
    {},
    { signal: observer.signal }
  );
  const rejected = expect(observed).rejects.toThrow("observer gone");
  await entered.promise;
  observer.abort(new Error("observer gone"));
  await rejected;
  const newClient = createBackendToolsClient(transport),
    task = (await newClient.listTasks())[0];
  expect(task.status).toBe("running");
  expect(cancellations).toBe(0);
  release.resolve();
  expect((await settled(runtime, task.id)).result).toBe("survived");
  await runtime.shutdown();
});

it("restores service availability when a settings write fails", async () => {
  const registry = new BackendToolRegistry(logger),
    storage = new MemoryStorage();
  await registry.register(service("tool"));
  const runtime = new BackendToolRuntime(registry, storage);
  await runtime.initialize();
  storage.fail = true;
  await expect(
    runtime.saveSettings({
      revision: 0,
      tools: { tool: { enabled: false, settings: {} } },
    })
  ).rejects.toThrow("disk unavailable");
  expect((await runtime.getSettings()).revision).toBe(0);
  expect(registry.list()[0].enabled).toBe(true);
  storage.fail = false;
  await runtime.shutdown();
});

it("leaves invalid persisted configuration untouched", async () => {
  const registry = new BackendToolRegistry(logger),
    storage = new MemoryStorage();
  storage.value = {
    version: 1,
    settings: {
      revision: 0,
      tools: { tool: { enabled: "invalid", settings: {} } },
    },
    tasks: [],
  } as unknown as ToolRuntimeState;
  const write = vi.spyOn(storage, "write"),
    runtime = new BackendToolRuntime(registry, storage);
  await expect(runtime.initialize()).rejects.toMatchObject({
    code: "INVALID_STORAGE",
  });
  expect(write).not.toHaveBeenCalled();
  await registry.shutdown();
});

it("reports a tool timeout promptly while retaining resource ownership until the method settles", async () => {
  const registry = new BackendToolRegistry(logger),
    release = deferred(),
    cleanup = vi.fn();
  let aborted = false;
  await registry.register(
    service("slow", {
      initialize(scope) {
        scope.defer(cleanup);
      },
      methods: [
        {
          timeoutMs: 10,
          metadata: { name: "run", parameters: [], returnType: "string" },
          async invoke(_args, context) {
            context.signal.addEventListener(
              "abort",
              () => {
                aborted = true;
              },
              { once: true }
            );
            await release.promise;
            return "late";
          },
        },
      ],
    })
  );
  await registry.configureAvailability({});
  await expect(
    registry.execute("slow", "run", {}, context())
  ).rejects.toMatchObject({ code: "TOOL_TIMEOUT" });
  expect(aborted).toBe(true);
  expect(cleanup).not.toHaveBeenCalled();
  release.resolve();
  await registry.shutdown();
  expect(cleanup).toHaveBeenCalledTimes(1);
});

// Protect persisted disable policy and lease ownership across dynamic registration and context calls.
it("applies persisted disable policy before hooks and keeps later factory services stopped", async () => {
  const registry = new BackendToolRegistry(logger),
    storage = new MemoryStorage(),
    initialize = vi.fn(),
    start = vi.fn();
  storage.value = {
    version: 1,
    settings: {
      revision: 1,
      tools: {
        disabled: { enabled: false, settings: {} },
        dynamic: { enabled: false, settings: {} },
      },
    },
    tasks: [],
  };
  await registry.register(
    service("disabled", { initialize, start }),
    service("enabled")
  );
  expect(initialize).not.toHaveBeenCalled();
  const runtime = new BackendToolRuntime(registry, storage);
  await runtime.initialize();
  await registry.registerFactory({
    id: "later",
    create: () => [service("dynamic", { initialize, start })],
  });
  expect(initialize).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  expect(
    registry
      .list()
      .filter((tool) => tool.enabled)
      .map((tool) => tool.id)
  ).toEqual(["enabled"]);
  await runtime.saveSettings({
    revision: 1,
    tools: {
      disabled: { enabled: true, settings: {} },
      dynamic: { enabled: false, settings: {} },
    },
  });
  expect(initialize).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(1);
  await runtime.shutdown();
});
it("drains cancelled Agent context extensions before disposing their resources", async () => {
  const registry = new BackendToolRegistry(logger),
    entered = deferred(),
    events: string[] = [];
  await registry.register(
    service("extension", {
      initialize(scope) {
        scope.defer(() => {
          events.push("dispose");
        });
      },
      async getExtraPromptContext(_settings, signal) {
        entered.resolve();
        await new Promise<void>((done) =>
          signal.addEventListener(
            "abort",
            () => {
              events.push("abort");
              done();
            },
            { once: true }
          )
        );
        events.push("return");
        return "late";
      },
    })
  );
  await registry.configureAvailability({});
  const result = registry.getExtraPromptContext(
    "extension",
    {},
    new AbortController().signal
  );
  const outcome = expect(result).rejects.toThrow();
  await entered.promise;
  await registry.configureAvailability({ extension: { enabled: false } });
  await outcome;
  expect(events).toEqual(["abort", "return", "dispose"]);
  await registry.shutdown();
});

it("merges domain defaults, saved settings and explicit arguments in the same execution path", async () => {
  const registry = new BackendToolRegistry(logger);
  await registry.register(
    service("configured", {
      defaultSettings: { theme: "light", fontSize: 14, optional: false },
    })
  );
  await registry.configureAvailability({});
  const savedContext = {
    ...context(),
    settings: { theme: "dark", fontSize: 18 },
  };
  const expected = { theme: "dark", fontSize: 20, optional: false };
  expect(
    await registry.execute("configured", "echo", { fontSize: 20 }, savedContext)
  ).toEqual(expected);
  expect(
    await registry.execute(
      "configured",
      "echo",
      { fontSize: 20 },
      savedContext,
      "agent"
    )
  ).toEqual(expected);
  await registry.shutdown();
});

async function pendingApproval(runtime: BackendToolRuntime) {
  for (let retry = 0; retry < 100; retry++) {
    const pending = await runtime.listApprovals();
    if (pending.length) return pending[0];
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error("Approval was not published");
}
function approvalService(effect: () => void): ToolService {
  return service("approved", {
    methods: [
      {
        timeoutMs: null,
        metadata: { name: "run", parameters: [], returnType: "boolean" },
        async invoke(_args, context) {
          await context.requestApproval(
            { title: "Confirm operation", details: { access: "host" } },
            context.signal
          );
          effect();
          return true;
        },
      },
    ],
  });
}
it("persists approval decisions before effects and settles concurrent observers once", async () => {
  const registry = new BackendToolRegistry(logger),
    storage = new MemoryStorage(),
    effect = vi.fn();
  await registry.register(approvalService(effect));
  const runtime = new BackendToolRuntime(registry, storage);
  try {
    await runtime.submit({
      operationId: "approved",
      toolId: "approved",
      method: "run",
      args: {},
    });
    const pending = await pendingApproval(runtime);
    expect(effect).not.toHaveBeenCalled();
    expect(storage.value!.tasks[0].snapshot.approval?.status).toBe("pending");
    const command = {
      taskId: pending.id,
      approvalId: pending.approval!.id,
      decision: "approve" as const,
    };
    storage.fail = true;
    await expect(runtime.resolveApproval(command)).rejects.toThrow(
      "disk unavailable"
    );
    expect(effect).not.toHaveBeenCalled();
    expect((await runtime.listApprovals())[0].approval?.status).toBe("pending");
    storage.fail = false;
    await Promise.all([
      runtime.resolveApproval(command),
      runtime.resolveApproval(command),
    ]);
    expect((await settled(runtime, pending.id)).status).toBe("completed");
    expect(effect).toHaveBeenCalledTimes(1);
    await expect(
      runtime.resolveApproval({ ...command, decision: "deny" })
    ).rejects.toMatchObject({ code: "APPROVAL_CONFLICT" });
  } finally {
    storage.fail = false;
    await runtime.shutdown();
  }
});
it.each(["deny", "cancel", "disable", "shutdown"] as const)(
  "releases approval waits on %s without executing effects",
  async (mode) => {
    const registry = new BackendToolRegistry(logger),
      effect = vi.fn();
    await registry.register(approvalService(effect));
    const runtime = new BackendToolRuntime(registry, new MemoryStorage());
    try {
      await runtime.submit({
        operationId: mode,
        toolId: "approved",
        method: "run",
        args: {},
      });
      const pending = await pendingApproval(runtime);
      if (mode === "deny")
        await runtime.resolveApproval({
          taskId: pending.id,
          approvalId: pending.approval!.id,
          decision: "deny",
        });
      else if (mode === "cancel") await runtime.cancel(pending.id);
      else if (mode === "disable")
        await runtime.saveSettings({
          revision: 0,
          tools: { approved: { enabled: false, settings: {} } },
        });
      else await runtime.shutdown();
      const result = await settled(runtime, pending.id);
      expect(["failed", "cancelled"]).toContain(result.status);
      expect(result.approval?.status).toBe(
        mode === "deny" ? "denied" : "expired"
      );
      expect(await runtime.listApprovals()).toEqual([]);
      expect(effect).not.toHaveBeenCalled();
    } finally {
      await runtime.shutdown();
    }
  }
);

it("keeps dynamic discovery under its service lease when its observer cancels", async () => {
  const entered = deferred(),
    release = deferred(),
    cleanup = vi.fn();
  const registry = new BackendToolRegistry(logger);
  await registry.register(
    service("dynamic:catalog", {
      initialize(scope) {
        scope.defer(cleanup);
      },
      async getMethods(signal) {
        entered.resolve();
        await release.promise;
        signal.throwIfAborted();
        return [];
      },
    })
  );
  await registry.configureAvailability({});
  const observer = new AbortController();
  const discovery = registry.describe("dynamic:catalog", observer.signal);
  await entered.promise;
  observer.abort(new Error("observer detached"));
  await expect(discovery).rejects.toThrow("observer detached");
  let closed = false;
  const shutdown = registry.shutdown().then(() => {
    closed = true;
  });
  try {
    await new Promise((done) => setTimeout(done, 10));
    expect(closed).toBe(false);
    expect(cleanup).not.toHaveBeenCalled();
  } finally {
    release.resolve();
  }
  await shutdown;
  expect(cleanup).toHaveBeenCalledOnce();
});

// Cleared results cannot silently become successful undefined values or re-execute an accepted operation.
it("reports a cleared replay through the public client without repeating the tool effect", async () => {
  const { createToolFixture } = await import("./fixture");
  const invoke = vi.fn(() => null);
  const fixture = createToolFixture(
    service("clear", {
      methods: [
        {
          metadata: { name: "echo", parameters: [], returnType: "object" },
          invoke,
        },
      ],
    })
  );
  await fixture.ready;
  try {
    expect(
      await fixture.client.execute(
        "clear",
        "echo",
        {},
        { operationId: "clear-operation" }
      )
    ).toBeNull();
    const task = (await fixture.client.findTask("clear-operation"))!;
    await fixture.runtime.cancelAndDrain(task.id);
    await fixture.client.clearTaskResult(task.id);
    await expect(
      fixture.client.execute(
        "clear",
        "echo",
        {},
        { operationId: "clear-operation" }
      )
    ).rejects.toMatchObject({ code: "TASK_RESULT_CLEARED", taskId: task.id });
    expect(invoke).toHaveBeenCalledOnce();
  } finally {
    await fixture.runtime.shutdown();
  }
});

// Cancellation may expose a terminal receipt while physical cleanup or recovery persistence is still pending.
it.each([
  ["aio-file-operator", "move_file"],
  ["aio-file-operator", "create_directory"],
  ["process", "run"],
])(
  "waits for %s/%s work and durable recovery outcome before accepting user review",
  async (toolId, method) => {
    const { createToolFixture, until } = await import("./fixture");
    const { ToolRecoveryError } = await import("../types");
    const entered = deferred(),
      release = deferred();
    const fixture = createToolFixture(
      service(toolId, {
        methods: [
          {
            metadata: { name: method, parameters: [], returnType: "object" },
            completionBound: true,
            async invoke() {
              entered.resolve();
              await release.promise;
              throw new ToolRecoveryError(
                "FILE_TRANSFER_RECOVERY_REQUIRED",
                "Inspect remaining source",
                { sourcePath: "/source" }
              );
            },
          },
        ],
      })
    );
    await fixture.ready;
    try {
      const task = await fixture.client.submit({
        operationId: "review-after-drain",
        toolId,
        method,
        args: {},
      });
      await entered.promise;
      await fixture.client.cancel(task.id);
      await expect(
        fixture.client.resolveFileRecovery(task.id, "a".repeat(64))
      ).rejects.toMatchObject({ code: "TASK_RESULT_IN_USE" });
      fixture.storage.fail = true;
      release.resolve();
      await until(
        () => fixture.client.read(task.id),
        (value) => value.snapshot.error?.code === "RESULT_NOT_SAVED"
      );
      await fixture.runtime.cancelAndDrain(task.id);
      await expect(
        fixture.client.resolveFileRecovery(task.id, "a".repeat(64))
      ).rejects.toMatchObject({ code: "TASK_RESULT_IN_USE" });
      fixture.storage.fail = false;
      const saved = await fixture.client.read(task.id);
      expect(saved.snapshot.status).toBe("cancelled");
      expect(saved.snapshot.error?.code).toBe(
        "FILE_TRANSFER_RECOVERY_REQUIRED"
      );
      const reviewed = await fixture.client.resolveFileRecovery(
        task.id,
        saved.fileRecoveryVersion!
      );
      expect(reviewed.result).toEqual({ sourcePath: "/source" });
      expect(reviewed.fileRecoveryResolvedAt).toEqual(expect.any(Number));
    } finally {
      fixture.storage.fail = false;
      release.resolve();
      await fixture.runtime.shutdown();
    }
  }
);
