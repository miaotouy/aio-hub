// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  WorkflowFields,
  WorkflowSpec,
} from "../../shared/runtime/comfyui";
import { dataObject } from "../storage/json-document";
import { fail, type Snapshot, type Graph } from "./app";
import type { ComfyClient } from "./client";
import type { Library } from "./library";

export function text(value: unknown, label: string) {
  if (typeof value !== "string" || !value.trim()) fail("请填写" + label);
  return value.trim();
}

// New and legacy desktop favorites share the existing form and output order.
function uniqueName(base: string, used: Set<string>) {
  let name = base;
  for (let i = 2; used.has(name); i++) name = base + " " + i;
  used.add(name);
  return name;
}

export function defaultSpec(app: Snapshot, names: Set<string>): WorkflowSpec {
  const labels = new Set<string>();
  return {
    workflow: uniqueName(app.name, names),
    summary: "",
    inputs: Object.fromEntries(
      app.targets.map(({ id: node, key: widget }, i) => {
        const input = app.inputs[i];
        const label = input.label.trim() || widget;
        // Integer property keys move ahead of other keys when enumerating JSON.
        const name = uniqueName(
          /^\d+$/.test(label) ? "输入 " + label : label,
          labels
        );
        return [name, { node, widget, required: input.kind === "image" }];
      })
    ),
    outputs: app.outputs,
  };
}

export function workflowFields(app: Snapshot): WorkflowFields {
  const inputs: WorkflowFields["inputs"] = [];
  const outputs: WorkflowFields["outputs"] = [];
  for (const [node, entry] of Object.entries(app.graph)) {
    const title = entry._meta?.title || entry.class_type;
    for (const [widget, value] of Object.entries(entry.inputs)) {
      if (!["string", "number", "boolean"].includes(typeof value)) continue;
      const i = app.targets.findIndex((t) => t.id === node && t.key === widget);
      const kind =
        app.inputs[i]?.kind ??
        (entry.class_type === "LoadImage" && widget === "image"
          ? "image"
          : Number.isInteger(value)
            ? "integer"
            : undefined);
      inputs.push({
        node,
        widget,
        label: app.inputs[i]?.label || title + " · " + widget,
        selected: i >= 0,
        ...(kind && { kind }),
      });
    }
    if (
      app.outputs.includes(node) ||
      app.originalOutputs?.includes(node) ||
      ["SaveImage", "SaveImageAdvanced", "PreviewImage"].includes(
        entry.class_type
      )
    )
      outputs.push({
        node,
        label: title,
        selected: app.outputs.includes(node),
      });
  }
  // Keep the saved order even when the execution graph lists the nodes differently.
  const order = (index: number) => (index < 0 ? Infinity : index);
  const position = (field: WorkflowFields["inputs"][number]) =>
    order(
      app.targets.findIndex(
        (t) => t.id === field.node && t.key === field.widget
      )
    );
  inputs.sort((a, b) => position(a) - position(b));
  outputs.sort(
    (a, b) =>
      order(app.outputs.indexOf(a.node)) - order(app.outputs.indexOf(b.node))
  );
  return { inputs, outputs };
}

export function checkName(data: Library, name: string, except?: string) {
  if (
    data.apps.some(
      (app) => app.appId !== except && app.agent?.workflow === name
    )
  )
    fail("工作流调用名已被使用，请换一个名称");
}

export async function configure(
  client: ComfyClient,
  source: { graph: Graph; outputs: string[]; originalOutputs?: string[] },
  raw: unknown
) {
  if (
    !dataObject(raw) ||
    !dataObject(raw.inputs) ||
    !Array.isArray(raw.outputs) ||
    !raw.outputs.length
  )
    fail("请提供具名输入和至少一个成品节点");
  const workflow = text(raw.workflow, "工作流调用名");
  const summary = raw.summary === "" ? "" : text(raw.summary, "一句话用途");
  const outputs = [
    ...new Set(raw.outputs.map((id) => text(id, "输出节点编号"))),
  ];
  const { graph } = source;
  const originalOutputs = source.originalOutputs ?? source.outputs;
  for (const id of outputs)
    if (
      !Object.hasOwn(graph, id) ||
      (!originalOutputs.includes(id) &&
        !["SaveImage", "SaveImageAdvanced", "PreviewImage"].includes(
          graph[id].class_type
        ))
    )
      fail("请选择可用的图片输出节点：" + id);
  const targets: Snapshot["targets"] = [];
  const fields = Object.entries(raw.inputs).map(([name, item]) => {
    if (!dataObject(item) || !name.trim() || name.trim() !== name)
      fail("请检查输入名称和节点配置：" + name);
    const id = text(item.node, "节点编号");
    const key = text(item.widget, "控件名称");
    if (
      !Object.hasOwn(graph, id) ||
      !Object.hasOwn(graph[id].inputs, key) ||
      !["string", "number", "boolean"].includes(typeof graph[id].inputs[key])
    )
      fail(name + " 未匹配到可编辑的控件");
    if (targets.some((t) => t.id === id && t.key === key))
      fail("重复绑定控件：" + name);
    if (item.required !== undefined && typeof item.required !== "boolean")
      fail(name + " 的 required 应为布尔值");
    targets.push({ id, key });
    return { name, item };
  });
  const snapshot = await client.snapshot(workflow, { graph, targets, outputs });
  const inputs: WorkflowSpec["inputs"] = Object.fromEntries(
    fields.map(({ name, item }, i) => {
      const field = snapshot.inputs[i];
      if (
        item.randomValue !== undefined &&
        (item.randomValue !== -1 || field.kind !== "integer")
      )
        fail(name + " 仅整数种子可声明 randomValue 为 -1");
      const { id: node, key: widget } = targets[i];
      return [
        name,
        {
          node,
          widget,
          required: field.kind === "image" || item.required === true,
          ...(item.randomValue === -1 && { randomValue: -1 }),
          ...(!!item.description && {
            description: text(item.description, "参数说明"),
          }),
        },
      ];
    })
  );
  const agent: WorkflowSpec = {
    workflow,
    summary,
    inputs,
    outputs,
    ...(!!raw.guide && { guide: text(raw.guide, "作者说明") }),
  };
  return { ...snapshot, agent, originalOutputs };
}

export type Published = Snapshot & { agent: WorkflowSpec };
export function published(data: Library) {
  return data.apps.filter((app): app is Published => !!app.agent);
}
export function details(app: Published) {
  const { workflow, summary, guide, inputs, outputs } = app.agent;
  return {
    workflow,
    summary,
    ...(guide && { guide }),
    outputs,
    outputType: "image",
    inputs: Object.fromEntries(
      Object.entries(inputs).map(([name, field], i) => {
        const { kind, initial, label: _label, ...limits } = app.inputs[i];
        return [
          name,
          {
            type: kind,
            ...(kind === "image" && {
              source:
                "聊天图片 ID、上一步的 assetIds[0] 原值，或角色素材完整 ref",
            }),
            ...limits,
            required: !!field.required,
            ...(field.description && { description: field.description }),
            ...(kind !== "image" && { default: initial }),
            ...(field.randomValue === -1 && { randomValue: -1 }),
          },
        ];
      })
    ),
  };
}

export function valuesFor(app: Published, raw: unknown) {
  if (!dataObject(raw)) fail("请按输入名称提供 inputs 对象");
  const { inputs } = app.agent;
  for (const name of Object.keys(raw))
    if (!Object.hasOwn(inputs, name)) fail("未知工作流输入：" + name);
  const seeds = new Map<string, number>();
  const values = Object.entries(inputs).map(([name, item], i) => {
    const field = app.inputs[i];
    const present = Object.hasOwn(raw, name);
    if (
      item.required &&
      (!present || (typeof raw[name] === "string" && !raw[name].trim()))
    )
      fail("请填写必填输入：" + name);
    let value = present ? raw[name] : field.initial;
    if (item.randomValue === -1) {
      if (value === -1) {
        const min = Math.max(0, Math.ceil(field.min ?? 0));
        const max = Math.min(
          Number.MAX_SAFE_INTEGER,
          Math.floor(field.max ?? Number.MAX_SAFE_INTEGER)
        );
        if (min > max) fail("种子范围无效：" + name);
        value = min + Math.floor(Math.random() * (max - min + 1));
      }
      if (typeof value !== "number" || !Number.isSafeInteger(value))
        fail("请输入安全整数种子：" + name);
      seeds.set(name, value);
    }
    return value;
  });
  return { values, seeds: Object.fromEntries(seeds) };
}
