// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  AppInput,
  AppValue,
  ComfyApp,
  ComfyRun,
} from "../../shared/runtime/comfyui";
import { dataObject } from "../storage/json-document";
import { ToolRuntimeError } from "../tools/types";

type Node = {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: { title?: string };
};
export type Graph = Record<string, Node>;
export type Workflow = {
  id?: string;
  extra?: { linearData?: { inputs?: unknown[]; outputs?: unknown[] } };
};
export type OutputImage = { filename: string; subfolder: string; type: string };
export type HistoryEntry = {
  prompt: [
    number,
    string,
    Graph,
    {
      create_time?: number;
      client_id?: string;
      extra_pnginfo?: {
        workflow?: Workflow;
      };
    },
  ];
  outputs: Record<string, { images?: OutputImage[] }>;
  status: {
    status_str: string;
    messages?: [string, { exception_message?: string }][];
  };
};
export type Snapshot = ComfyApp & {
  originalOutputs?: string[];
  sourceApiBaseUrl?: string;
  workflow?: Workflow;
  graph: Graph;
  targets: { id: string; key: string }[];
  outputs: string[];
};
// Keep only the selected output nodes for recovery, even if the app is later
// replaced or removed. The run history never needs a graph or user inputs.
export type StoredRun = ComfyRun &
  Pick<Snapshot, "outputs"> & { seeds?: Record<string, number> };
export function fail(message: string): never {
  throw new ToolRuntimeError("COMFYUI", message);
}
const scalar = (v: unknown): v is AppValue =>
  typeof v === "string" ||
  typeof v === "boolean" ||
  (typeof v === "number" && Number.isFinite(v));

// Only resolve APP references against Comfy's compiled graph. Identical local IDs
// in two subgraph instances must never silently select the first instance.
export function resolveApp(entry: HistoryEntry) {
  const resolved = resolveBindings(
    entry.prompt[2],
    entry.prompt[3].extra_pnginfo?.workflow
  );
  if (resolved.outputs.some((id) => !entry.outputs[id]?.images?.length))
    fail("当前仅支持图片输出，请在 APP Builder 中选择图片结果");
  return resolved;
}
export function resolveBindings(graph: Graph, workflow?: Workflow) {
  const app = workflow?.extra?.linearData;
  if (
    !Array.isArray(app?.inputs) ||
    !Array.isArray(app.outputs) ||
    !app.outputs.length ||
    !dataObject(graph)
  )
    fail("请在 APP Builder 中选择输入和图片输出，运行成功后刷新");
  const ids = Object.keys(graph);
  function resolve(ref: unknown, key?: string) {
    if (typeof ref !== "string" && typeof ref !== "number")
      fail("应用控件引用无效");
    const value = String(ref);
    // Newer APP files also use a workflow-qualified widget reference.
    const qualified =
      key &&
      workflow?.id &&
      value.startsWith(`${workflow.id}:`) &&
      value.endsWith(`:${key}`);
    const local = qualified
      ? value.slice(workflow.id!.length + 1, -(key!.length + 1))
      : value;
    const matches = ids.filter(
      (id) =>
        (id === local || (!qualified && id.endsWith(`:${local}`))) &&
        (!key || Object.prototype.hasOwnProperty.call(graph[id].inputs, key))
    );
    if (matches.length !== 1)
      fail(
        `无法唯一定位${key ? `参数 ${key}` : "输出"}，请在 ComfyUI 中调整后重试`
      );
    return matches[0];
  }
  const targets = app.inputs.map((pair) => {
    if (!Array.isArray(pair) || typeof pair[1] !== "string" || !pair[1])
      fail("应用输入格式无效");
    const key = pair[1];
    const id = resolve(pair[0], key);
    if (!scalar(graph[id].inputs[key]))
      fail(`参数 ${key} 需要由 ComfyUI 计算，请使用原工作流`);
    return { id, key };
  });
  const outputs = app.outputs.map((ref) => resolve(ref));
  return { graph, targets, outputs };
}

export function describeInput(
  node: Node,
  key: string,
  definition: unknown
): AppInput {
  const value = node.inputs[key];
  if (!scalar(value) || !Array.isArray(definition))
    fail(`未找到参数 ${key} 的控件定义，请检查节点版本`);
  const [type, raw] = definition;
  const config = dataObject(raw) ? raw : {};
  const names: Record<string, string> = {
    image: "图片",
    model_name: "模型",
    text: "提示词",
    width: "宽度",
    height: "高度",
    steps: "步数",
    seed: "种子",
    denoise: "降噪强度",
    strength_model: "模型强度",
    batch_size: "批量大小",
  };
  const title = node._meta?.title;
  const label =
    title && (key === "image" || key === "model_name")
      ? title
      : [title, names[key] || key].filter(Boolean).join(" · ");
  if (
    config.image_upload ||
    (node.class_type === "LoadImage" && key === "image")
  )
    return { label, kind: "image", initial: "" };
  const choices = Array.isArray(type) ? type : config.options;
  if (Array.isArray(choices) && choices.every(scalar)) {
    if (!choices.includes(value))
      fail(`${label} 的原选项已失效，请重新运行工作流`);
    return { label, kind: "choice", initial: value, options: choices };
  }
  if (type === "BOOLEAN" && typeof value === "boolean")
    return { label, kind: "boolean", initial: value };
  if (type === "STRING" && typeof value === "string")
    return {
      label,
      kind: "text",
      initial: value,
      multiline: !!config.multiline,
    };
  if ((type === "INT" || type === "FLOAT") && typeof value === "number") {
    const field: AppInput = {
      label,
      kind: type === "INT" ? "integer" : "number",
      initial: value,
    };
    for (const prop of ["min", "max", "step"] as const) {
      const n = config[prop];
      if (typeof n === "number" && Number.isFinite(n)) field[prop] = n;
    }
    return field;
  }
  return fail(`请在 ComfyUI 中操作特殊控件：${label}`);
}

export function bindValues(app: Snapshot, values: unknown) {
  if (!Array.isArray(values) || values.length !== app.inputs.length)
    fail("请重新选择应用并填写参数");
  const graph = structuredClone(app.graph);
  app.inputs.forEach((field, index) => {
    const value: unknown = values[index];
    if (
      !scalar(value) ||
      typeof value !== typeof field.initial ||
      (field.kind === "image" && !value) ||
      (field.options && !field.options.includes(value)) ||
      (field.kind === "integer" && !Number.isInteger(value)) ||
      (typeof value === "number" &&
        (value < (field.min ?? -Infinity) || value > (field.max ?? Infinity)))
    )
      fail(`请检查${field.label} 的取值`);
    const { id, key } = app.targets[index];
    graph[id].inputs[key] = value;
  });
  return graph;
}
