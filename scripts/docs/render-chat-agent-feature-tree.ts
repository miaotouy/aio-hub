// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

// The Markdown trees are the source of truth. Embed their data so the map
// also works when opened directly from disk.
const doc = new URL("../../docs/architecture/chat-agent-feature-tree.md", import.meta.url);
const map = new URL("./chat-agent-feature-map.html", doc);
const markdown = await Bun.file(doc).text();
const html = await Bun.file(map).text();

type Node = { label: string; children: Node[] };
const root: Node = { label: "Chat 与 Agent", children: [] };
const sections = new Map<string, Node>();
const blocks = markdown.matchAll(
  /<!-- menu-tree:([\w-]+) -->\r?\n\s*```text\r?\n([\s\S]+?)\r?\n```/g,
);
for (const [, id, block] of blocks) {
  if (sections.has(id)) throw new Error(`重复的功能树：${id}`);
  const [label, ...lines] = block.split(/\r?\n/);
  const section: Node = { label, children: [] };
  const parents = [section];
  for (const line of lines) {
    const match = line.match(/^((?:│  |   )*)[├└]─ (\S.*)$/);
    if (!match) throw new Error(`${id}：无法读取树节点：${line}`);
    const depth = match[1].length / 3 + 1;
    if (!parents[depth - 1]) throw new Error(`${id}：节点缺少父级：${line}`);
    const node: Node = { label: match[2], children: [] };
    parents[depth - 1].children.push(node);
    parents.splice(depth, parents.length, node);
  }
  sections.set(id, section);
}
for (let i = 1; i <= 8; i++) {
  const section = sections.get(String(i));
  if (!section) throw new Error(`缺少功能树：${i}`);
  root.children.push(section);
}
const settings = sections.get("settings");
if (!settings) throw new Error("缺少聊天设置树");
const chatHeader = root.children[0].children.find((node) => node.label === "对话区顶部");
const settingsEntry = chatHeader?.children.findIndex((node) => node.label === settings.label);
if (!chatHeader || settingsEntry === undefined || settingsEntry < 0) {
  throw new Error("对话区顶部缺少聊天设置入口");
}
chatHeader.children[settingsEntry] = settings;

const pattern = /(<script id="feature-tree-data" type="application\/json">)\r?\n[\s\S]*?\r?\n(<\/script>)/;
if (!pattern.test(html)) throw new Error("放射图缺少数据区");
function serialize(node: Node, depth = 0): string {
  const indent = "  ".repeat(depth);
  const name = JSON.stringify(node.label).replaceAll("<", "\\u003c");
  if (!node.children.length) return `${indent}{"label":${name},"children":[]}`;
  const children = node.children.map((child) => serialize(child, depth + 1)).join(",\n");
  return `${indent}{"label":${name},"children":[\n${children}\n${indent}]}`;
}
const json = serialize(root);
const newline = html.includes("\r\n") ? "\r\n" : "\n";
const updated = html.replace(pattern, (_, open, close) =>
  [open, json, close].join(newline),
);
if (updated !== html) await Bun.write(map, updated);
