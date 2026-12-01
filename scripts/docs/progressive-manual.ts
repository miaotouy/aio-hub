// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { manualLocationHref } from "../../src/shared/manual/types";
import type { CompiledOperation, CompiledOperationMap } from "./operation-map";

const text = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\n", " ");

/** Keep a complete task or UI group together; leaf controls share their workspace's topic. */
export function progressiveManual(map: CompiledOperationMap) {
  const artifacts: Record<string, string> = {};
  const byId = new Map(map.nodes.map((node) => [node.id, node]));
  const topics: { id: string; label: string; nodes: CompiledOperation[] }[] =
    [];
  const lookup: Record<string, { file: string; anchor: string }> = {};
  const addTopic = (node: CompiledOperation) => {
    const leaves = node.children.map((id) => byId.get(id)!);
    topics.push({
      id: node.id,
      label: node.label,
      nodes: [node, ...leaves.filter((child) => !child.children.length)],
    });
    for (const child of leaves.filter((child) => child.children.length))
      addTopic(child);
  };
  for (const rootId of map.roots) {
    const root = byId.get(rootId)!;
    lookup[rootId] = { file: "index.md", anchor: rootId };
    const direct: CompiledOperation[] = [];
    for (const id of root.children) {
      const child = byId.get(id)!;
      if (child.children.length) addTopic(child);
      else direct.push(child);
    }
    if (direct.length)
      topics.push({
        id: rootId,
        label: `${root.label}常用操作`,
        nodes: direct,
      });
  }
  for (const topic of topics) {
    const file = `topics/${topic.id}.md`;
    for (const node of topic.nodes) lookup[node.id] = { file, anchor: node.id };
  }
  const referenceFor = new Map<string, string>();
  for (const rootId of map.roots) {
    if (byId.get(rootId)!.inputs?.length)
      referenceFor.set(rootId, `references/${rootId}.workspace.md`);
  }
  for (const topic of topics) {
    if (topic.nodes.some((node) => node.inputs?.length)) {
      for (const node of topic.nodes) {
        if (node.inputs?.length)
          referenceFor.set(node.id, `references/${topic.id}.md`);
      }
    }
  }
  const preamble = `应用版本：${map.appVersion}`;
  const href = (id: string, prefix: string) =>
    `${prefix}${lookup[id].file}#${lookup[id].anchor}`;
  const link = (id: string, prefix: string) =>
    `[${text(byId.get(id)!.label)}](${href(id, prefix)})`;
  const context = (node: CompiledOperation) => {
    const chain: CompiledOperation[] = [];
    let current: CompiledOperation | undefined = node;
    while (current) {
      chain.unshift(current);
      current = current.parent ? byId.get(current.parent) : undefined;
    }
    return [
      `入口路径：${node.entryPath.map(text).join(" → ")}`,
      "",
      ...(node.location
        ? [`所在页面：\`${manualLocationHref(node.location)}\``, ""]
        : []),
      ...(node.conditions.length
        ? [`使用条件：${node.conditions.map(text).join("；")}`, ""]
        : []),
      ...(node.result ? [`操作结果：${text(node.result)}`, ""] : []),
      ...(node.persistence
        ? [`保存 / 生效：${text(node.persistence)}`, ""]
        : []),
      ...chain
        .filter((item) => item.confirmation)
        .flatMap((item) => [
          `确认（${text(item.label)}）：${text(item.confirmation!)}`,
          "",
        ]),
    ];
  };
  const inputs = (node: CompiledOperation, prefix: string) =>
    referenceFor.has(node.id)
      ? [
          `输入项：[${text(node.label)}字段参考](${prefix}${referenceFor.get(node.id)}#${node.id})`,
          "",
        ]
      : [];
  const index = [
    `# ${text(map.title)} · 操作导航`,
    "",
    preamble,
    "",
    text(map.summary),
    "",
    "[应用目录](../../index.md)",
    "",
    "## 常见任务",
    "",
  ];
  for (const workflow of map.workflows) {
    index.push(
      `- [${text(workflow.label)}](tasks/${workflow.id}.md)：${text(workflow.goal)}`
    );
    const lines = [
      `# ${text(workflow.label)}`,
      "",
      preamble,
      "",
      text(workflow.goal),
      "",
      "[模块导航](../index.md)",
      "",
    ];
    workflow.steps.forEach((step, i) => {
      const node = byId.get(step.operation)!;
      lines.push(
        `## ${i + 1}. ${text(node.label)}`,
        "",
        text(step.instruction),
        "",
        ...context(node),
        ...inputs(node, "../"),
        `继续查阅：${link(node.id, "../")}`,
        ""
      );
    });
    artifacts[`tasks/${workflow.id}.md`] = lines.join("\n");
  }
  index.push("", "## 工作区与专题", "");
  for (const rootId of map.roots) {
    const node = byId.get(rootId)!;
    index.push(
      `<a id="${node.id}"></a>`,
      "",
      `### ${text(node.label)}`,
      "",
      ...context(node)
    );
    if (node.inputs?.length) {
      // A workspace can itself expose input fields. Retain these in its own reference.
      artifacts[referenceFor.get(node.id)!] = renderReference(
        [node],
        node.label
      );
      index.push(...inputs(node, ""));
    }
    for (const topic of topics.filter(
      (topic) => topic.nodes[0].workspace === rootId
    ))
      index.push(`- [${text(topic.label)}](topics/${topic.id}.md)`);
    index.push("");
  }
  function renderReference(nodes: CompiledOperation[], label: string) {
    const lines = [
      `# ${text(label)} · 字段参考`,
      "",
      preamble,
      "",
      "[模块导航](../index.md)",
      "",
    ];
    for (const node of nodes.filter((node) => node.inputs?.length)) {
      lines.push(
        `<a id="${node.id}"></a>`,
        "",
        `## ${text(node.label)}`,
        "",
        ...context(node)
      );
      for (const input of node.inputs!) {
        lines.push(
          `- **${text(input.label)}**${input.description ? `：${text(input.description)}` : ""}${input.condition ? `；条件：${text(input.condition)}` : ""}${input.options ? `；可选：${input.options.map(text).join(" / ")}` : ""}${input.range ? `；范围：${text(input.range)}` : ""}`
        );
      }
      lines.push("", `操作说明：${link(node.id, "../")}`, "");
    }
    return lines.join("\n");
  }
  for (const topic of topics) {
    const lines = [
      `# ${text(map.title)} · ${text(topic.label)}`,
      "",
      preamble,
      "",
      "[模块导航](../index.md)",
      "",
    ];
    for (const node of topic.nodes) {
      lines.push(
        `<a id="${node.id}"></a>`,
        "",
        `## ${text(node.label)}`,
        "",
        ...context(node),
        ...inputs(node, "../")
      );
      if (node.children.length)
        lines.push(
          `下级操作：${node.children.map((id) => link(id, "../")).join("、")}`,
          ""
        );
    }
    artifacts[`topics/${topic.id}.md`] = lines.join("\n");
    if (topic.nodes.some((node) => node.inputs?.length))
      artifacts[`references/${topic.id}.md`] = renderReference(
        topic.nodes,
        topic.label
      );
  }
  artifacts["index.md"] = index.join("\n");
  artifacts["lookup.json"] =
    JSON.stringify(
      {
        schemaVersion: 1,
        appVersion: map.appVersion,
        toolId: map.toolId,
        operations: lookup,
      },
      null,
      2
    ) + "\n";
  return artifacts;
}
