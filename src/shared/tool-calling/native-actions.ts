// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MethodMetadata, MethodParameter } from "../../services/types";
import type { ToolCallConfig } from "../agents/types";
import type { ToolArguments } from "../runtime/tools";
import type { ToolDefinitionInput } from "./protocol";
import { projectNativeParameters } from "./native-parameters";
import { projectFileSearch } from "./native-directory";

interface Family {
  toolId: string;
  name: string;
  label: string;
  selector: "action" | "language" | "kind" | "workflow";
  actions: Record<string, string>;
  description: string;
}
// Families are projected only when all actions are delivered together. Loading
// a single action by name keeps its own schema and stable wire identity.
const families: Family[] = [
  {
    toolId: "agent-assets",
    name: "save_asset",
    label: "保存素材",
    selector: "action",
    actions: { collect: "collect_asset", update: "update_asset" },
    description:
      "单条 collect 传 source、name，update 由 ref 确定目标库，换图用 source 可填自己的图片 ref。多条请按库用 items 或 sourceFile 一次提交，改名或移动后使用新 ref。",
  },
  {
    toolId: "agent-assets",
    name: "manage_asset_group",
    label: "管理素材分组",
    selector: "action",
    actions: {
      create: "create_asset_group",
      update: "update_asset_group",
      delete: "delete_asset_group",
    },
    description:
      "按 group ID 创建、编辑或删除分组。修改名称保留 ID；删除分组将素材移至未分组。",
  },
  {
    toolId: "agent-assets",
    name: "manage_assets",
    label: "删除或恢复素材",
    selector: "action",
    actions: { delete: "delete_assets", restore: "restore_assets" },
    description:
      "delete 传 refs，保留30天。restore 传 batch_id，可用 item_ids 指定部分条目。",
  },
  {
    toolId: "process",
    name: "script",
    label: "运行脚本",
    selector: "language",
    actions: { shell: "shell", js: "run_js" },
    description:
      "js 使用独立 Bun 进程，支持顶层 await，用 console.log 输出。shell 每次独立运行，默认 Windows 用 pwsh 或 PowerShell，其他平台用 sh。",
  },
  {
    toolId: "media-generator:agent",
    name: "inspect_models",
    label: "查询模型与参数",
    selector: "kind",
    actions: { list: "list_models", inspect: "get_model_parameters" },
    description:
      "省略 kind 列出绑定模型、渠道和默认项；填 kind 查该类模型的参数、输入和限制，model 省略用默认模型。",
  },
  {
    toolId: "comfyui",
    name: "inspect_workflows",
    label: "查询工作流与参数",
    selector: "workflow",
    actions: { list: "list_workflows", inspect: "get_workflow_parameters" },
    description:
      "省略参数列出工作流。keyword 按名称或用途筛选，唯一命中时一并查参数。也可直接传完整 workflow 查看参数和成品节点。",
  },
];

type Route = { family: Family; methods: Map<string, MethodMetadata> };
export function projectNativeTool(
  input: ToolDefinitionInput,
  config?: ToolCallConfig,
  deferred = false
) {
  const projected = deferred
    ? { tool: input, content: undefined }
    : projectFileSearch(input, config);
  const { tool, routes } = projectActions(
    projectNativeParameters(projected.tool, config),
    config
  );
  return {
    tool,
    routes,
    originals: projected.tool.methods,
    content: projected.content,
  };
}

/** History can still target an authorized action after its siblings were disabled. */
export function nativeActionRoutes(
  tool: ToolDefinitionInput,
  config?: ToolCallConfig
) {
  const routes: Route[] = [];
  if (
    tool.factoryId === "vcp-bridge" ||
    tool.factoryId?.startsWith("plugin:") ||
    config?.overrides?.[tool.toolId]?.enabled
  )
    return routes;
  for (const family of families) {
    if (tool.toolId !== family.toolId) continue;
    const selected = new Map<string, MethodMetadata>();
    for (const [action, name] of Object.entries(family.actions)) {
      const method = tool.methods.find((m) => m.name === name);
      if (
        !method ||
        method.bridgeNative !== undefined ||
        config?.overrides?.[tool.toolId + ":" + name]?.enabled
      )
        continue;
      selected.set(action, method);
    }
    if (selected.size) routes.push({ family, methods: selected });
  }
  return routes;
}

function projectActions(tool: ToolDefinitionInput, config?: ToolCallConfig) {
  const routes = new Map<string, Route>();
  let methods = tool.methods;
  for (const { family, methods: selected } of nativeActionRoutes(
    tool,
    config
  )) {
    if (selected.size !== Object.keys(family.actions).length) continue;
    const fields = new Map<string, MethodParameter>();
    for (const method of selected.values()) {
      for (const field of method.parameters) {
        if (!fields.has(field.name)) fields.set(field.name, field);
      }
    }
    const parameters: MethodParameter[] = [...fields.values()].map((p) => ({
      ...p,
      required: [...selected.values()].every((m) =>
        m.parameters.some((f) => f.name === p.name && f.required)
      ),
    }));
    if (family.selector === "action" || family.selector === "language")
      parameters.unshift({
        name: family.selector,
        type: [...selected.keys()].map((k) => "'" + k + "'").join(" | "),
        required: true,
      });
    const members = [...selected.values()];
    // Keep new provider-specific constraints on the original declarations.
    if (
      members.some((m) =>
        m.parameters.some((p) => fields.get(p.name)?.type !== p.type)
      )
    )
      continue;
    const first = methods.find((m) => members.includes(m))!;
    for (const param of parameters) {
      if (family.name === "inspect_models" && param.name === "model")
        param.description = "查询结果中的完整标识";
      if (family.name === "manage_asset_group" && param.name === "name")
        param.description = "显示名称";
      if (family.name === "save_asset" && param.name === "group")
        param.description = "目标分组 ID，未分组用 default";
      if (family.name === "save_asset" && param.name === "items")
        param.description =
          "同库 1–256 项，整批校验通过后一次保存，按顺序返回结果。update 每项传 ref 和要改的 name、group、description 或换图 source；换图共用一个恢复批次。collect 每项传 source、name，可选 group、description。图片合计最多 256 MiB。";
    }
    const combined: MethodMetadata = {
      name: family.name,
      displayName: family.label,
      description:
        family.description +
        (family.name === "save_asset" && config?.nativeOrchestration
          ? " 编排时先查完各页，再用 await call('save_asset',{action:'update',items}) 提交，仅 return 所需的 count 或 items。多批按顺序写入同一库。"
          : ""),
      parameters,
      agentCallable: true,
      returnType: "object",
    };
    methods = methods
      .filter((m) => m === first || !members.includes(m))
      .map((m) => (m === first ? combined : m));
    routes.set(family.name, { family, methods: selected });
  }
  return { tool: routes.size ? { ...tool, methods } : tool, routes };
}

export function bindAction(route: Route, arguments_: ToolArguments) {
  const { family, methods } = route;
  const args = { ...arguments_ };
  let key = args[family.selector];
  if (family.selector === "kind" || family.selector === "workflow")
    key = key === undefined ? "list" : "inspect";
  else delete args[family.selector];
  const method = typeof key === "string" ? methods.get(key) : undefined;
  if (!method)
    throw new Error(
      "请指定 " + family.selector + "，可选 " + [...methods.keys()].join("、")
    );
  if (
    Object.keys(args).some((k) => !method.parameters.some((p) => p.name === k))
  )
    throw new Error("请只传入当前动作支持的参数");
  const required = method.parameters
    .filter(
      (p) =>
        p.required && p.defaultValue === undefined && args[p.name] === undefined
    )
    .map((p) => p.name);
  if (
    family.name === "save_asset" &&
    args.items === undefined &&
    args.sourceFile === undefined
  ) {
    if (key === "collect") {
      if (args.source === undefined && args.asset_id === undefined)
        required.push("source");
      if (args.name === undefined) required.push("name");
    } else if (args.ref === undefined) required.push("ref");
  }
  if (required.length) throw new Error("当前动作需要 " + required.join("、"));
  const resolveWorkflow =
    family.name === "inspect_workflows" &&
    key === "list" &&
    typeof args.keyword === "string" &&
    !!args.keyword.trim();
  return { method, args, resolveWorkflow };
}
