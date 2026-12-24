// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { backendFileOperatorMethods } from "../../../shared/tools/file-operator-methods";
import { createNativeToolPlan } from "./native-tools";
import { loadCallResult } from "./native-directory";

const files = {
  toolId: "aio-file-operator",
  toolName: "文件",
  methods: [
    ...backendFileOperatorMethods,
    {
      name: "get_media_path",
      parameters: [],
      agentCallable: true,
      returnType: "object",
    },
  ],
};
const call = (name: string, args: object) => ({
  id: crypto.randomUUID(),
  type: "function" as const,
  function: { name, arguments: JSON.stringify(args) },
});

it("adds only requested native methods for the rest of this generation and preserves the earlier prefix", async () => {
  const plan = createNativeToolPlan("openai-chat-completions", [files]);
  const first = plan.declarations;
  const [load] = await plan.parseCalls([
    call("load_tools", { group: "workspace" }),
  ]);
  expect(loadCallResult(load, plan.loadGroup!).status).toBe("success");
  const next = plan.declarations;
  expect(next.slice(0, first.length)).toEqual(first);
  expect(next.length).toBeGreaterThan(first.length);
  const create = plan.methodSources!.find(
    (m) => m.registeredMethodName === "create_directory"
  )!.name;
  plan.loadGroup!("workspace");
  expect(plan.declarations).toEqual(next);
  const request = call(create, { path: "out" });
  expect((await plan.parseCalls([request]))[0]).toMatchObject({
    methodName: "create_directory",
    nativeArgs: { path: "out" },
  });
  const fresh = createNativeToolPlan("openai-chat-completions", [files]);
  expect((await fresh.parseCalls([request]))[0].validation?.isValid).toBe(
    false
  );
  expect((await fresh.parseCalls([request], true))[0].methodName).toBe(
    "create_directory"
  );
});
it("routes a filename filter with a query to content search and keeps filename-only grants narrow", async () => {
  const search = async (methods: typeof files.methods) => {
    const plan = createNativeToolPlan("openai-responses", [
      { ...files, methods },
    ]);
    const name = plan.methodSources!.find(
      (m) => m.registeredMethodName === "search_files"
    )!.name;
    return plan.parseCalls([
      call(name, { pattern: "*.ts" }),
      call(name, { query: "key", pattern: "*.ts" }),
    ]);
  };
  const [names, lines] = await search(files.methods);
  expect(names.methodName).toBe("search_files");
  expect(lines).toMatchObject({
    methodName: "search_content",
    nativeArgs: { pattern: "*.ts", query: "key" },
  });
  const [, denied] = await search(
    files.methods.filter((m) => m.name !== "search_content")
  );
  expect(denied.validation?.isValid).toBe(false);
});
