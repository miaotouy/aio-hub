// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import MarkdownIt from "markdown-it";

export interface GuidePage {
  id: string;
  title: string;
  body: string;
  modelStatus?: boolean;
}
export interface Guide {
  title: string;
  pages: GuidePage[];
}

// Keep the document format independent of Vue and the host router. Links are
// selections, never browser navigation. The host decides which actions exist.
const md = new MarkdownIt({ html: false, breaks: true }).disable([
  "image",
  "autolink",
]);
md.renderer.rules.link_open = (tokens, i, _opts, env) => {
  const target = tokens[i].attrGet("href") ?? "";
  env.links.push(target);
  return `<button type="button" data-guide-link="${md.utils.escapeHtml(target)}">`;
};
md.renderer.rules.link_close = () => "</button>";

export function renderPage(body: string) {
  const links: string[] = [];
  const html = md.render(body, { links });
  return { html, links };
}

export function parseGuide(value: unknown): Guide {
  const doc = value as Guide;
  if (
    typeof doc?.title !== "string" ||
    !doc.title.trim() ||
    !Array.isArray(doc.pages) ||
    !doc.pages.length
  ) {
    throw new Error("请填写指南名称并保留至少一页");
  }
  const ids = new Set<string>();
  const pages = doc.pages.map((p, i) => {
    if (
      typeof p?.id !== "string" ||
      !/^[\w-]+$/.test(p.id) ||
      ids.has(p.id) ||
      typeof p.title !== "string" ||
      !p.title.trim() ||
      typeof p.body !== "string"
    ) {
      throw new Error(`请检查第 ${i + 1} 页的标题、正文和唯一页面编号`);
    }
    ids.add(p.id);
    return {
      id: p.id,
      title: p.title.trim(),
      body: p.body,
      modelStatus: p.modelStatus === true,
    };
  });
  for (const page of pages) {
    for (const link of renderPage(page.body).links) {
      if (link.startsWith("#") && !ids.has(link.slice(1)))
        throw new Error(
          `「${page.title}」指向的页面 ${link} 已缺失，请修改链接`
        );
      if (
        !link.startsWith("#") &&
        !link.startsWith("tool:/") &&
        !actions.some((a) => a.target === link)
      )
        throw new Error(`「${page.title}」含有无法打开的链接：${link}`);
    }
  }
  return { title: doc.title.trim(), pages };
}

export const actions = [
  { target: "action:cloud", label: "添加云端渠道" },
  { target: "action:local", label: "接入本地模型" },
  { target: "action:compatible", label: "添加兼容服务" },
  { target: "action:import", label: "粘贴导入配置" },
  { target: "action:channels", label: "管理渠道" },
  { target: "action:chat", label: "开始对话" },
  { target: "action:home", label: "浏览全部工具" },
];
