// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ComfyConnection } from "../../shared/runtime/comfyui";
import { dataObject } from "../storage/json-document";
import { fail, type Graph, type Snapshot } from "./app";

export async function preflight(
  app: Snapshot,
  graph: Graph,
  target: ComfyConnection,
  objectInfo: (type: string) => Promise<unknown>
): Promise<void> {
  // A connection can be edited in place, and the default can move after publishing.
  const changed = app.sourceApiBaseUrl
    ? app.sourceApiBaseUrl !== target.apiBaseUrl
    : (app.editorConnectionId ?? app.defaultConnectionId) !==
      target.connectionId;
  if (!changed && target.kind === "local") return;

  const uploads = app.targets.filter((_, i) => app.inputs[i].kind === "image");
  const definitions = new Map<string, Record<string, unknown>>();
  for (const [id, { class_type: type, inputs }] of Object.entries(graph)) {
    const node = `${type}（${id}）`;
    let fields = definitions.get(type);
    if (!fields) {
      const info = await objectInfo(type);
      const definition = dataObject(info) && info[type];
      if (!dataObject(definition))
        fail(`「${target.name}」缺少节点 ${node}，请安装节点或更换运行位置`);
      if (!dataObject(definition.input))
        fail(`无法读取「${target.name}」上节点 ${node} 的输入定义`);
      fields = definition.input;
      definitions.set(type, fields);
    }
    const required = dataObject(fields.required) ? fields.required : {};
    const optional = dataObject(fields.optional) ? fields.optional : {};
    for (const key of Object.keys(required)) {
      if (inputs[key] == null)
        fail(
          `「${target.name}」的节点 ${node} 缺少必填输入 ${key}，请检查节点版本或更换运行位置`
        );
    }
    for (const [key, value] of Object.entries(inputs)) {
      // Links are resolved by ComfyUI. Bound images still hold AIO asset IDs.
      if (Array.isArray(value) || value == null) continue;
      if (uploads.some((field) => field.id === id && field.key === key))
        continue;
      const field = required[key] ?? optional[key];
      const [kind, raw] = Array.isArray(field) ? field : [];
      const config = dataObject(raw) ? raw : {};
      const image =
        config.image_upload ||
        (key === "image" &&
          ["LoadImage", "LoadImageMask", "LoadImageOutput"].includes(type));
      if (changed && image && typeof value === "string" && value)
        fail(
          `节点 ${node} 的 ${key} 引用了原机器的图片「${value}」，请在 APP Builder 中公开此输入并重新绑定图片，或切回原运行位置`
        );
      const options = Array.isArray(kind) ? kind : config.options;
      if (Array.isArray(options) && !options.includes(value))
        fail(
          `「${target.name}」的节点 ${node} 缺少 ${key} 选项「${value}」，请检查${image ? "图片" : "模型或节点版本"}，或更换运行位置`
        );
    }
  }
}
