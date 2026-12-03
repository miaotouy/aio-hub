// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { messageToMarkdown, messageToPlainText } from "../messageCopy";

it("converts mixed Markdown and HTML while keeping code and tables", () => {
  const source =
    '# 标题\n\n**Markdown** 与 <em>HTML</em>\n\n<table><tr><th>名称</th><th>值</th></tr><tr><td>甲</td><td>42</td></tr></table>\n\n```ts\nconst x = "<b>literal</b>";\n\n  run(x);\n```';
  const result = messageToMarkdown(source);
  expect(result).toContain("# 标题");
  expect(result).toContain("**Markdown**");
  expect(result).toMatch(/[_*]HTML[_*]/);
  expect(result).toMatch(/\| 名称\s*\| 值\s*\|/);
  expect(result).toContain('const x = "<b>literal</b>";\n\n  run(x);');
});

it("copies readable headings, lists, links, tables and exact code text", () => {
  const source =
    "# 标题\n\n段落 **加粗**\n\n1. 第一项\n2. [文档](https://example.com)\n\n| 名称 | 值 |\n| --- | --- |\n| 甲 | 42 |\n\n```text\n  <b>代码</b>\n\n\n    缩进\n```";
  const result = messageToPlainText(source);
  expect(result).toContain("标题\n\n段落 加粗");
  expect(result).toContain("1. 第一项\n2. 文档 (https://example.com)");
  expect(result).toContain("名称\t值\n甲\t42");
  expect(result).toContain("  <b>代码</b>\n\n\n    缩进\n");
});

it("preserves nested list order and converts HTML blocks and line breaks", () => {
  const result = messageToPlainText(
    '<h2>结果</h2><p>第一行<br>第二行</p><ol start="3"><li>父项<ul><li>子项</li></ul></li></ol>'
  );
  expect(result).toContain("结果\n\n第一行\n第二行");
  expect(result).toContain("3. 父项\n  - 子项");
});
