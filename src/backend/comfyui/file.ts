// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { dataObject } from "../storage/json-document";
import { assertJson } from "../tools/types";
import { fail, resolveBindings, type Graph, type Workflow } from "./app";
import type { ComfyPorts } from "./client";

// Runs in a disposable, unprivileged ComfyUI page. Keep this function self-contained.
function convertInPage(key: string, serialized: string) {
  const page = globalThis as unknown as Record<string, unknown> & {
    LiteGraph?: { registered_node_types?: Record<string, unknown> };
    app?: {
      graph?: unknown;
      loadGraphData(
        data: unknown,
        clean: boolean,
        restoreView: boolean,
        name: string
      ): Promise<void>;
      graphToPrompt(): Promise<{ workflow: Workflow; output: Graph }>;
    };
  };
  if (page[key]) return;
  page[key] = { state: "running" };
  async function convert() {
    while (
      !page.app?.graph ||
      !page.LiteGraph?.registered_node_types?.LoadImage
    )
      await new Promise((resolve) => setTimeout(resolve, 100));
    const data = JSON.parse(serialized);
    // Older workflows lack an id. Stamp the disposable copy so a failed load
    // cannot silently import the page's previous graph.
    const id = (data.id ||= crypto.randomUUID());
    const app = page.app;
    await app.loadGraphData(data, true, true, "AIO Import.json");
    const { workflow, output } = await app.graphToPrompt();
    if (workflow.id !== id) throw Error("workflow mismatch");
    page[key] = {
      state: "complete",
      result: {
        title: "ComfyUI",
        html: JSON.stringify(output),
        url: location.href,
      },
    };
  }
  void convert().catch(() => {
    page[key] = { state: "failed" };
  });
}

async function compile(
  workflow: Workflow,
  port: number,
  capture: ComfyPorts["capturePage"],
  signal: AbortSignal
) {
  if (!capture)
    fail(
      "当前宿主无法转换画布，请在 ComfyUI 运行后导入成品 PNG 或从运行历史收藏"
    );
  const serialized = JSON.stringify(JSON.stringify(workflow));
  if (
    Buffer.byteLength(serialized) +
      Buffer.byteLength(convertInPage.toString()) +
      128 >
    256 * 1024
  )
    fail("工作流超过页面转换上限，请导入带执行图的 PNG 或从运行历史收藏");
  try {
    const result = await capture(
      port,
      (key) =>
        `(${convertInPage.toString()})(${JSON.stringify(key)},${serialized});`,
      signal
    );
    return JSON.parse(result.html) as unknown;
  } catch {
    signal.throwIfAborted();
    return fail(
      "转换失败，请检查本机 ComfyUI 端口、前端和所需节点，或在 ComfyUI 运行后从历史收藏"
    );
  }
}

function executionGraph(value: unknown): value is Graph {
  return (
    dataObject(value) &&
    Object.keys(value).length > 0 &&
    Object.entries(value).every(
      ([id, node]) =>
        !!id.trim() &&
        dataObject(node) &&
        typeof node.class_type === "string" &&
        !!node.class_type.trim() &&
        node.class_type !== "." &&
        node.class_type !== ".." &&
        (node._meta == null ||
          (dataObject(node._meta) &&
            (node._meta.title == null ||
              typeof node._meta.title === "string"))) &&
        dataObject(node.inputs)
    )
  );
}

function parseWorkflow(content: string) {
  let input: unknown;
  try {
    input = JSON.parse(content.replace(/^\uFEFF/, ""));
  } catch {
    fail("工作流 JSON 格式无效，请检查文件");
  }
  if (!dataObject(input)) fail("请选择 ComfyUI 工作流或 API 格式的 JSON");
  return input;
}

// A bridge message must contain both parts from graphToPrompt. Never load page
// data into the disposable local editor, even if the execution graph is missing.
export function resolvePublication(content: unknown) {
  if (typeof content !== "string") fail("请从编辑器重新发布工作流");
  if (Buffer.byteLength(content) > 4 * 1024 * 1024)
    fail("画布和执行图超过 4 MiB，请改用文件导入");
  const input = parseWorkflow(content);
  assertJson(input);
  const { workflow, output } = input;
  if (
    !dataObject(workflow) ||
    !Array.isArray(workflow.nodes) ||
    !workflow.nodes.length ||
    !workflow.nodes.every(
      (node) =>
        dataObject(node) &&
        (typeof node.id === "number" ||
          (typeof node.id === "string" && node.id.trim())) &&
        typeof node.type === "string" &&
        node.type.trim()
    )
  )
    fail("未找到可编辑的 ComfyUI 画布，请检查工作流后重新发布");
  return { workflow, ...resolveGraph(output, workflow) };
}

export async function resolveFile(
  content: unknown,
  port: number | undefined,
  capture: ComfyPorts["capturePage"],
  signal: AbortSignal,
  retainWorkflow = false
) {
  if (typeof content !== "string") fail("请选择工作流文件");
  const input = parseWorkflow(content);
  const metadata =
    dataObject(input.extra_data) && dataObject(input.extra_data.extra_pnginfo)
      ? input.extra_data.extra_pnginfo
      : undefined;
  const visual = Array.isArray(input.nodes)
    ? input
    : (input.workflow ?? metadata?.workflow);
  const workflow = dataObject(visual) ? (visual as Workflow) : undefined;
  let graph: unknown = executionGraph(input)
    ? input
    : (input.prompt ?? input.output);
  if (
    graph === undefined &&
    dataObject(visual) &&
    Array.isArray(visual.nodes) &&
    visual.nodes.length
  ) {
    if (port === undefined)
      fail(
        "仅本机连接支持转换画布，请在 ComfyUI 中导出 API 格式的 JSON 后导入"
      );
    graph = await compile(visual, port, capture, signal);
  }
  return {
    ...resolveGraph(graph, workflow),
    ...(retainWorkflow && workflow && { workflow }),
  };
}

function resolveGraph(graph: unknown, workflow?: Workflow) {
  if (!executionGraph(graph))
    fail("未找到有效的 ComfyUI 执行图，请重新导出工作流");
  const app = workflow?.extra?.linearData;
  if (app?.inputs?.length || app?.outputs?.length)
    return resolveBindings(graph, workflow);
  // Plain API exports have no public controls. Preserve every saved input verbatim.
  const outputs = Object.keys(graph).filter((id) =>
    ["SaveImage", "PreviewImage", "SaveImageAdvanced"].includes(
      graph[id].class_type
    )
  );
  if (!outputs.length)
    fail("未找到标准图片输出，请在 APP Builder 中选择图片输出后重新导出");
  return { graph, targets: [], outputs };
}
