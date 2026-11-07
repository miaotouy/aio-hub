// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createToolFixture } from "@/backend/tools/__tests__/fixture";
import { ToolRuntimeError } from "@/backend/tools/types";
import type { ToolMethod, ToolService } from "@/backend/tools/types";

export function createCallingFixture() {
  let timeoutSignal: AbortSignal | undefined;
  const method = (
    name: string,
    invoke: ToolMethod["invoke"],
    parameters: ToolMethod["metadata"]["parameters"] = [],
    extra: Partial<ToolMethod["metadata"]> = {}
  ): ToolMethod => ({
    metadata: {
      name,
      displayName: name,
      description: name,
      returnType: "object",
      agentCallable: true,
      parameters,
      ...extra,
    },
    invoke,
  });
  const tool = (
    id: string,
    methods: ToolMethod[],
    extra: Partial<ToolService> = {}
  ): ToolService => ({ id, name: id, methods, ...extra });
  const fixture = createToolFixture(
    tool("mock-sync", [
      method("echo", (args) => `${args.prefix ?? ""}${args.message}`, [
        { name: "message", type: "string", required: true },
        { name: "prefix", type: "string", defaultValue: "" },
      ]),
      method("add", (args) => String(Number(args.a) + Number(args.b)), [
        { name: "a", type: "number", required: true },
        { name: "b", type: "number", required: true },
      ]),
      method("toggleFlag", (args) => String(args.flag), [
        { name: "flag", type: "boolean", required: true },
      ]),
      method(
        "notCallable",
        () => {
          throw new Error("Private method invoked");
        },
        [],
        { agentCallable: false }
      ),
      method("readContext", () => ({
        result: { accepted: true },
        executionMetadata: { sourceCount: 2 },
      })),
      method("failWithCode", () => {
        throw new ToolRuntimeError("TEST_FORBIDDEN", "forbidden");
      }),
    ]),
    tool("mock-timeout", [
      method(
        "longRunning",
        async (args, context) => {
          timeoutSignal = context.signal;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, Number(args.delayMs));
            context.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true }
            );
          });
          return "done";
        },
        [{ name: "delayMs", type: "number", defaultValue: 5000 }]
      ),
    ]),
    tool("mock-security", [
      method("safeRead", (args) => `read:${args.path}`, [
        { name: "path", type: "string", required: true },
      ]),
      method(
        "dangerousWrite",
        async (args, context) => {
          await context.requestApproval(
            { kind: "permission", title: "写入文件", details: args },
            context.signal
          );
          return `wrote to ${args.path}: ${args.content}`;
        },
        [
          { name: "path", type: "string", required: true },
          { name: "content", type: "string", required: true },
        ],
        { approval: "always" }
      ),
    ]),
    tool("mock-async", [
      method("longTask", () => "任务完成", [], {
        executionMode: "async",
        asyncConfig: { hasProgress: true, cancellable: true },
      }),
    ]),
    tool(
      "mock-schema",
      [
        method("getConfig", (args) => args, [
          { name: "theme", type: "string" },
          { name: "fontSize", type: "number" },
        ]),
      ],
      { defaultSettings: { theme: "light", fontSize: 14 } }
    )
  );
  return { ...fixture, getTimeoutSignal: () => timeoutSignal };
}
