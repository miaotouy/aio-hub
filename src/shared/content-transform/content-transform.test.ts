// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  summarizeContent,
  transformContent,
  transformHtmlElement,
} from "./index";
import { readingMessageContent } from "../chat/reading-content";

describe("content conversion", () => {
  it("extracts a card's body before shortening its preview and excludes executable text", () => {
    const source = `<div style="${"padding:12px;".repeat(60)}"><style>.x{color:red}</style><h2>咕咕 &amp; 你</h2><p>姐姐，你忙完了？😀😀</p><button>继续</button><script>alert(1)</script></div>`;
    expect(summarizeContent(source, 100)).toBe(
      "咕咕 & 你 姐姐，你忙完了？😀😀 继续"
    );
    expect(summarizeContent(source, 17)).toBe(
      "咕咕 & 你 姐姐，你忙完了？😀😀…"
    );
  });
  it("preserves surrounding Markdown, literal code and formulae when converting HTML", () => {
    const prefix =
      "# 标题\n\n- 第一项\n- 第二项\n\n```html\n<div>代码</div>\n```\n\n`<style>字面量</style>` $x<y$\n\n";
    const output = transformContent(prefix + "<p>正文<br>换行</p>", {
      format: "markdown",
    });
    expect(output.startsWith(prefix)).toBe(true);
    expect(output).toContain("正文  \n换行");
    expect(transformContent(prefix, { format: "text" })).toContain(
      "<div>代码</div>"
    );
  });
  it("converts nested mixed syntax and separates adjacent HTML blocks", () => {
    const result = transformContent(
      "<div>\n## 内部标题\n\n- 一\n- 二\n</div><p>下一段</p>",
      { format: "markdown" }
    );
    expect(result.trim()).toBe("## 内部标题\n\n- 一\n- 二\n\n下一段");
  });
  it("preserves table columns, hard breaks and literal pipes", () => {
    const source =
      "<table><tr><th>名称</th><th>值</th></tr><tr><td>A|B</td><td>1<br>2</td></tr></table>";
    expect(transformContent(source, { format: "markdown" }).trim()).toBe(
      "| 名称 | 值 |\n| --- | --- |\n| A\\|B | 1<br>2 |"
    );
    expect(transformContent(source, { format: "text" })).toBe(
      "名称 | 值\nA|B | 1 / 2"
    );
  });
  it("retains merged table geometry in safe HTML", () => {
    const source =
      '<table onclick="bad()"><tr><th colspan="2">总览</th></tr><tr><td>甲</td><td>乙<script>bad()</script></td></tr></table>';
    const result = new DOMParser().parseFromString(
      transformContent(source, { format: "markdown" }),
      "text/html"
    );
    expect(result.querySelector("th")?.colSpan).toBe(2);
    expect(result.body.textContent?.trim()).toBe("总览甲乙");
    expect(result.querySelector("script,[onclick]")).toBeNull();
    const formatted = new DOMParser().parseFromString(
      transformContent(
        '<table><tr><td colspan="2"><strong>重点</strong>与<code>a`b</code></td></tr></table>',
        { format: "markdown" }
      ),
      "text/html"
    );
    expect(formatted.querySelector("strong")?.textContent).toBe("重点");
    expect(formatted.querySelector("code")?.textContent).toBe("a`b");
    expect(
      transformContent(
        '<table><tr><td rowspan="2">甲</td><td>10</td></tr><tr><td>20</td></tr></table>',
        { format: "text" }
      )
    ).toBe("甲 | 10\n甲 | 20");
  });
  it("retains literal stars in pure HTML and does not mutate its DOM", () => {
    const doc = new DOMParser().parseFromString(
      "<p>*literal* &amp; <strong>bold</strong></p><p>next</p>",
      "text/html"
    );
    expect(transformHtmlElement(doc.body, { format: "markdown" })).toBe(
      "\\*literal\\* & **bold**\n\nnext"
    );
    expect(transformHtmlElement(doc.body, { format: "text" })).toBe(
      "*literal* & bold\n\nnext"
    );
    expect(doc.querySelector("strong")?.textContent).toBe("bold");
  });
  it("keeps media references portable while summaries use their descriptions", () => {
    const source =
      '<p><a href="../a">来源</a><img data-src="pic.png" alt="示意图"></p><video src="clip.mp4"></video>';
    const text = transformContent(source, {
      format: "text",
      baseUrl: "https://example.org/docs/",
    });
    expect(text).toContain("来源 (https://example.org/a)");
    expect(text).toContain("示意图 (https://example.org/docs/pic.png)");
    expect(text).toContain("视频 (https://example.org/docs/clip.mp4)");
    expect(summarizeContent(source, 80)).toBe("来源示意图 视频");
  });
  it("preserves configured context thinking and omits unfinished thinking from summaries", () => {
    const think = "<analysis>keep <b>raw</b></analysis>";
    expect(
      transformContent("<p>body</p>" + think, {
        format: "markdown",
        purpose: "context",
        thinkTagNames: ["analysis"],
      })
    ).toContain(think);
    expect(summarizeContent("正文<think>未完成推理", 100)).toBe("正文");
  });
  it("preserves reasoning order when it interrupts HTML or a code fence", () => {
    const message = {
      content: [
        { id: "a", type: "text" as const, text: "<div>前面" },
        { id: "b", type: "reasoning" as const, text: "中间推理" },
        { id: "c", type: "text" as const, text: "后面</div>" },
      ],
    };
    const content = readingMessageContent(message, {
      convertHtmlToMarkdown: true,
    });
    expect(content.indexOf("前面")).toBeLessThan(content.indexOf("中间推理"));
    expect(content.indexOf("中间推理")).toBeLessThan(content.indexOf("后面"));
    expect(
      readingMessageContent(message, {
        convertHtmlToMarkdown: true,
        includeReasoning: false,
      }).trim()
    ).toBe("前面后面");
    message.content[0].text = "```html\n<div>前面";
    message.content[2].text = "后面</div>\n```";
    const code = readingMessageContent(message, {
      convertHtmlToMarkdown: true,
    });
    expect(code).toContain("<div>前面\n```\n\n**思考**");
    expect(code).toContain("```html\n后面</div>");
  });
});
