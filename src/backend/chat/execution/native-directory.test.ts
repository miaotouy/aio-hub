// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";
import { backendFileOperatorMethods } from "../../../shared/tools/file-operator-methods";
import { createNativeToolPlan } from "./native-tools";
import { loadCallResult } from "./native-directory";

const files = {
  toolId: "aio-file-operator",
  toolName: "文件交互工具",
  methods: [
    ...backendFileOperatorMethods,
    {
      name: "get_media_path",
      nativeDirectory: { group: "workspace", delivery: "deferred" as const },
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

it("loads the displayed names, keywords and groups once in catalog order, respecting role selection", async () => {
  const config = {
    ...DEFAULT_TOOL_CALL_CONFIG,
    enabled: true,
    methodDelivery: {
      "agent-assets_create_asset_group": "deferred",
      "agent-assets_update_asset_group": "deferred",
      comfyui_list_workflows: "deferred",
    } as const,
  };
  const method = (name: string, displayName: string, group = "assets") => ({
    name,
    displayName,
    agentCallable: true,
    parameters: [],
    returnType: "object",
    nativeDirectory: { group },
  });
  const assets = {
    toolId: "agent-assets",
    toolName: "角色素材",
    methods: [
      method("query_assets", "查询素材"),
      method("create_asset_group", "创建素材分组"),
      method("update_asset_group", "编辑素材分组"),
    ],
  };
  const workflows = {
    toolId: "comfyui",
    toolName: "工作流",
    methods: [method("list_workflows", "工作流列表", "workflows")],
  };
  const plan = createNativeToolPlan(
    "openai-responses",
    [assets, workflows],
    config
  );
  const first = plan.declarations;
  const revoked = {
    ...config,
    toolToggles: { "agent-assets": true },
    methodToggles: { "agent-assets_create_asset_group": false },
  };
  expect(
    plan.loadGroup!({ methods: ["创建素材分组"] }, revoked)
  ).toBeUndefined();
  expect(
    plan.loadGroup!({ methods: ["创建素材分组", "已停用"] })
  ).toBeUndefined();
  expect(plan.declarations).toEqual(first);
  expect(plan.loadGroup!({ methods: ["创建素材分组"] })).toEqual([
    "agent-assets:create_asset_group",
  ]);
  expect(plan.declarations.length).toBe(first.length + 1);
  expect(plan.loadGroup!({ query: "整理素材分组" })).toHaveLength(2);
  expect(plan.loadGroup!({ groups: ["workflows", "assets"] })).toHaveLength(3);
  const after = plan.declarations;
  plan.loadGroup!({ methods: ["update_asset_group"], group: "workflows" });
  expect(plan.declarations).toEqual(after);
  expect(
    plan.methodSources!.slice(first.length).map((s) => s.registeredMethodName)
  ).toEqual(["create_asset_group", "update_asset_group", "list_workflows"]);
  const partial = createNativeToolPlan(
    "openai-responses",
    [{ ...assets, methods: assets.methods.slice(0, 1) }],
    config
  );
  expect(partial.loadGroup?.({ query: "整理素材分组" })).toBeUndefined();
  const [blocked] = await partial.parseCalls([
    call(after[first.length].function.name, {}),
  ]);
  expect(blocked.validation?.isValid).toBe(false);
});

it("leaves declarations unchanged when only generic discovery terms match", async () => {
  const plan = createNativeToolPlan("openai-responses", [files]);
  const first = plan.declarations;
  const queries = ["创建角色", "工具编排", "创建", "工具", "create role"];
  const requests = await plan.parseCalls(
    queries.map((query) => call("load_tools", { query }))
  );
  for (const request of requests)
    expect(loadCallResult(request, plan.loadGroup!).status).toBe("error");
  expect(plan.declarations).toEqual(first);

  expect(plan.loadGroup!({ query: "创建目录" })).toEqual([
    "aio-file-operator:create_directory",
  ]);
  expect(plan.loadGroup!({ query: "get working directory" })).toEqual([
    "aio-file-operator:get_working_directory",
  ]);
});

it("points to already declared functions and respects current authorization", async () => {
  const agentManager = {
    toolId: "agent-manager",
    toolName: "角色管理",
    methods: [
      {
        name: "create_agent",
        displayName: "创建角色",
        parameters: [],
        agentCallable: true,
        returnType: "object",
      },
    ],
  };
  const config = {
    ...DEFAULT_TOOL_CALL_CONFIG,
    enabled: true,
    nativeOrchestration: true,
    toolToggles: { "aio-file-operator": true, "agent-manager": true },
  };
  const plan = createNativeToolPlan(
    "openai-responses",
    [files, agentManager],
    config
  );
  const first = plan.declarations;
  const createAgentName = plan.methodSources!.find(
    (method) => method.registeredMethodName === "create_agent"
  )!.name;
  const [create, orchestrate] = await plan.parseCalls([
    call("load_tools", { methods: ["创建角色"] }),
    call("load_tools", { query: "工具编排" }),
  ]);
  expect(loadCallResult(create, plan.loadGroup!, config)).toMatchObject({
    status: "success",
    result: expect.stringContaining(createAgentName),
  });
  expect(loadCallResult(orchestrate, plan.loadGroup!, config)).toMatchObject({
    status: "success",
    result: expect.stringContaining("orchestrate"),
  });

  const revoked = {
    ...config,
    methodToggles: { "agent-manager_create_agent": false },
    nativeOrchestration: false,
  };
  expect(loadCallResult(create, plan.loadGroup!, revoked).status).toBe("error");
  expect(loadCallResult(orchestrate, plan.loadGroup!, revoked).status).toBe(
    "error"
  );
  expect(plan.declarations).toEqual(first);
});

it("suggests a selector from the current deferred catalog", async () => {
  const plan = createNativeToolPlan(
    "openai-responses",
    [
      {
        ...files,
        methods: files.methods.filter(
          (method) => method.name === "create_directory"
        ),
      },
    ],
    {
      ...DEFAULT_TOOL_CALL_CONFIG,
      enabled: true,
      methodDelivery: { "aio-file-operator_create_directory": "deferred" },
    }
  );
  const declaration = plan.declarations.find(
    ({ function: fn }) => fn.name === "load_tools"
  )!;
  expect(declaration.function.parameters).toMatchObject({
    properties: {
      query: {
        description: expect.stringContaining(
          "aio-file-operator:create_directory"
        ),
      },
    },
  });
  const [request] = await plan.parseCalls([
    call("load_tools", { query: "aio-file-operator:create_directory" }),
  ]);
  expect(loadCallResult(request, plan.loadGroup!).status).toBe("success");
});

it("makes batch actions available only when their tools have been loaded, even in a fully deferred catalog", async () => {
  const methods = files.methods.filter((m) =>
    ["write", "apply_diff"].includes(m.name)
  );
  const config = {
    ...DEFAULT_TOOL_CALL_CONFIG,
    enabled: true,
    nativeOrchestration: true,
    methodDelivery: {
      "aio-file-operator_write": "deferred",
      "aio-file-operator_apply_diff": "deferred",
    } as const,
  };
  const plan = createNativeToolPlan(
    "openai-responses",
    [{ ...files, methods }],
    config
  );
  const names = () => plan.declarations.map((d) => d.function.name);
  expect(names()).toEqual(["load_tools"]);
  plan.loadGroup!({ methods: ["apply_diff"] });
  expect(names()).toEqual(
    expect.arrayContaining(["apply_patch", "orchestrate"])
  );
  await expect(
    plan.bindChild!("write", { path: "out", content: "hello" })
  ).rejects.toThrow();
  plan.loadGroup!({ methods: ["write"] });
  expect(
    (await plan.bindChild!("write", { path: "out", content: "hello" }))
      .methodName
  ).toBe("write");
  const direct = createNativeToolPlan(
    "openai-responses",
    [{ ...files, methods }],
    { ...config, maxIterations: 1 }
  );
  expect(
    (await direct.bindChild!("write", { path: "out", content: "hello" }))
      .methodName
  ).toBe("write");
});

it("adds orchestration only once an eligible local method is delivered alongside bridge calls", () => {
  const config = {
    ...DEFAULT_TOOL_CALL_CONFIG,
    enabled: true,
    nativeOrchestration: true,
  };
  const method = {
    name: "lookup",
    parameters: [],
    agentCallable: true,
    returnType: "object",
  };
  const bridge = {
    toolId: "vcp:notes",
    toolName: "Notes",
    factoryId: "vcp-bridge",
    methods: [{ ...method, bridgeNative: { description: "Read notes" } }],
  };
  const local = { toolId: "notes", toolName: "Local notes", methods: [method] };
  const names = (plan: ReturnType<typeof createNativeToolPlan>) =>
    plan.declarations.map((d) => d.function.name);
  const bridgeOnly = createNativeToolPlan("openai-responses", [bridge], config);
  expect(names(bridgeOnly)).toHaveLength(1);
  expect(names(bridgeOnly)).not.toContain("orchestrate");
  const initial = createNativeToolPlan(
    "openai-responses",
    [bridge, local],
    config
  );
  expect(names(initial)).toContain("orchestrate");
  const later = createNativeToolPlan("openai-responses", [bridge, local], {
    ...config,
    methodDelivery: { notes_lookup: "deferred" },
  });
  expect(names(later)).toContain("load_tools");
  expect(names(later)).not.toContain("orchestrate");
  later.loadGroup!("notes");
  expect(names(later)).toEqual(expect.arrayContaining(names(initial)));
});
