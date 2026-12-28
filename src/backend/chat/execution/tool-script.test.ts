// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { deferred } from "../../tools/__tests__/fixture";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";
import { runNativeBatch } from "./native-batch";
import { createNativeToolPlan } from "./native-tools";
import { runToolScript } from "./tool-script";

it("bounds parallel work and lets an isolated guest filter the ordered results", async () => {
  const slow = deferred();
  let active = 0,
    peak = 0;
  const value = await runToolScript(
    `
 const rows=await Promise.all([3,1,4,2,5].map(id=>call("read",{id})));
 return {ids:rows.filter(row=>row.id>2).map(row=>row.id),host:[typeof process,typeof require,typeof Bun,typeof fetch]};
 `,
    async (_, args) => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      if (args.id === 3) await slow.promise;
      if (args.id === 5) slow.resolve();
      active--;
      return args;
    },
    new AbortController().signal
  );
  expect(peak).toBe(3);
  expect(JSON.parse(value)).toEqual({
    ids: [3, 4, 5],
    host: Array(4).fill("undefined"),
  });
});

it("interrupts runaway guest code without dispatching queued actions", async () => {
  const invoke = vi.fn();
  await expect(
    runToolScript(
      'call("write",{}); while(true){}',
      invoke,
      new AbortController().signal
    )
  ).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  expect(
    await runToolScript("return 42", invoke, new AbortController().signal)
  ).toBe("42");
});

async function scriptRequest(code: string) {
  const plan = createNativeToolPlan(
    "openai-responses",
    [
      {
        toolId: "fixture",
        toolName: "Fixture",
        methods: [
          {
            name: "save",
            agentCallable: true,
            returnType: "object",
            parameters: [{ name: "id", type: "number", required: false }],
          },
          {
            name: "read",
            agentCallable: true,
            returnType: "object",
            parameters: [{ name: "id", type: "number", required: false }],
          },
        ],
      },
    ],
    { ...DEFAULT_TOOL_CALL_CONFIG, nativeOrchestration: true }
  );
  const [request] = await plan.parseCalls([
    {
      id: "parent",
      type: "function",
      function: { name: "orchestrate", arguments: JSON.stringify({ code }) },
    },
  ]);
  return { plan, request };
}

it("routes bridge calls outside QuickJS and disambiguates local methods with the same name", async () => {
  const method = {
    name: "BilibiliSearch",
    parameters: [],
    agentCallable: true,
    returnType: "object",
  };
  const bridge = {
    toolId: "vcp:BilibiliFetch",
    toolName: "BilibiliFetch",
    factoryId: "vcp-bridge",
    methods: [{ ...method, bridgeNative: { description: "Search" } }],
  };
  const config = {
    ...DEFAULT_TOOL_CALL_CONFIG,
    enabled: true,
    nativeOrchestration: true,
  };
  const mixed = (name: string) =>
    createNativeToolPlan(
      "openai-responses",
      [
        bridge,
        { toolId: "local", toolName: "Local", methods: [{ ...method, name }] },
      ],
      config
    );
  const plan = mixed("lookup");
  const direct = plan.methodSources!.find(
    (source) => source.toolId === bridge.toolId
  )!.name;
  const dispatch = vi.fn();
  for (const name of [method.name, direct, bridge.toolId + ":" + method.name]) {
    const [request] = await plan.parseCalls([
      {
        id: "parent",
        type: "function",
        function: {
          name: "orchestrate",
          arguments: JSON.stringify({
            code: `return await call("${name}", {})`,
          }),
        },
      },
    ]);
    const result = await runNativeBatch(
      request,
      plan,
      dispatch,
      new AbortController().signal,
      config
    );
    expect(result.status).toBe("error");
    const suggested = result.result.match(/vcp_[a-zA-Z0-9_-]+/)?.[0];
    expect(suggested).toBe(direct);
    expect(
      await plan.parseCalls([
        {
          id: "retry",
          type: "function",
          function: { name: suggested!, arguments: "{}" },
        },
      ])
    ).toMatchObject([
      { toolId: bridge.toolId, methodName: method.name, nativeArgs: {} },
    ]);
  }
  expect(dispatch).not.toHaveBeenCalled();
  const overlap = mixed(method.name);
  const local = overlap.methodSources!.find(
    (source) => source.toolId === "local"
  )!.name;
  await expect(overlap.bindChild!(method.name, {})).rejects.toThrow(local);
  expect(await overlap.bindChild!(local, {})).toMatchObject({
    toolId: "local",
    methodName: method.name,
  });
});

const batch = '[1,2,3,4,5,6].map(id => call("save", {id}))';
it.each([
  {
    code: 'call("save"); call("read"); call("save"); return "done"',
    dispatched: [],
    skipped: [
      { method: "save", count: 2 },
      { method: "read", count: 1 },
    ],
  },
  {
    code: `try { await Promise.all(${batch}) } catch { return "caught" }`,
    dispatched: [1, 2, 3],
    skipped: [{ method: "save", count: 3 }],
  },
  {
    code: `try { await Promise.all(${batch}) } catch { await call("read",{id:7}); return "caught" }`,
    dispatched: [1, 2, 3, 4, 5, 6, 7],
    skipped: [],
  },
  {
    code: `return await Promise.allSettled(${batch})`,
    dispatched: [1, 2, 3, 4, 5, 6],
    skipped: [],
  },
])(
  "accounts for queued calls when finishing $code",
  async ({ code, dispatched, skipped }) => {
    const { plan, request } = await scriptRequest(code);
    const seen: number[] = [];
    const result = await runNativeBatch(
      request,
      plan,
      async (child) => {
        const id = Number(child.nativeArgs?.id);
        seen.push(id);
        return {
          requestId: child.requestId,
          toolName: child.toolName,
          status: id === 1 ? "error" : "success",
          result: id === 1 ? "failed" : "ok",
          durationMs: 1,
          metadata: { taskId: "task-" + id },
        };
      },
      new AbortController().signal,
      { nativeOrchestration: true }
    );
    expect(seen, result.result).toEqual(dispatched);
    expect(result.metadata?.steps).toHaveLength(dispatched.length);
    expect(result.status).toBe(skipped.length ? "error" : "success");
    if (skipped.length) {
      expect(result.metadata?.undispatched).toEqual({
        count: 3,
        methods: skipped,
      });
      for (const { method, count } of skipped)
        expect(result.result).toContain(`${method} ×${count}`);
      if (dispatched.length) expect(result.result).toContain("task-3");
    }
  }
);

it("reports successful steps and stops at the budget even inside a guest catch", async () => {
  const code = `
    await call("save");
    while(remainingCalls()>0) await call("read");
    try { await call("save"); } catch { return "ignored" }
  `;
  const { plan, request } = await scriptRequest(code);
  const seen: string[] = [];
  const result = await runNativeBatch(
    request,
    plan,
    async (child) => {
      seen.push(child.methodName);
      return {
        requestId: child.requestId,
        toolName: child.toolName,
        status: "success",
        result: "ok",
        durationMs: 1,
        metadata: { taskId: "receipt-" + seen.length },
      };
    },
    new AbortController().signal,
    { nativeOrchestration: true }
  );
  expect(result.status).toBe("error");
  expect(seen).toHaveLength(256);
  expect(seen.filter((m) => m === "save")).toHaveLength(1);
  expect(result.result).toMatch(/receipt-1\b/);
  expect(result.result).toContain("receipt-256");
  expect(result.metadata?.steps).toHaveLength(seen.length);
});
