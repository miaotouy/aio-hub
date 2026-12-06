// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  summarizeContent,
  projectMessageContent,
  transformContent,
  transformHtmlElement,
} from "./index";
import { readingMessageContent } from "../chat/reading-content";
import MarkdownIt from "markdown-it";

const render = (source: string) =>
  new DOMParser().parseFromString(
    new MarkdownIt({ html: true }).render(source),
    "text/html"
  ).body;

describe("content conversion", () => {
  it("projects nested reasoning through the syntax tree and keeps code examples literal", () => {
    const nested = projectMessageContent(
      "<think>outer <think>inner</think> tail</think>answer",
      150
    );
    expect(nested).toMatchObject({
      preview: "answer",
      hasThinking: true,
      thinkingPreview: "outer inner tail",
    });
    const literal = projectMessageContent(
      "`<think>example</think>`\n\n~~~html\n<think>code</think>\n~~~",
      150
    );
    expect(literal).toMatchObject({
      hasThinking: false,
      thinkingPreview: null,
    });
    expect(literal.preview).toContain("<think>example</think>");
    expect(
      projectMessageContent("<script><think>hidden</think></script>body", 150)
    ).toMatchObject({
      preview: "body",
      hasThinking: false,
      thinkingPreview: null,
    });
  });
  it("projects completed message actions in order while keeping code, quotes and thinking out of the options", () => {
    const result = projectMessageContent(
      [
        '<div><p>请选择 😀</p><button type="send" value="first">相同</button><button type="input" value="second">相同</button><button type="copy">复制</button></div>',
        '<think><button type="send">思考</button></think>',
        '<script><button type="send">脚本</button></script>',
        '`<button type="send">代码</button>`',
        '> <button type="send">引用</button>',
        '<div><button type="send" value="unfinished">未完成',
      ].join("\n\n"),
      500
    );
    expect(result.actions).toEqual([
      { action: "send", label: "相同", content: "first" },
      { action: "input", label: "相同", content: "second" },
      { action: "copy", label: "复制", content: "复制" },
    ]);
    expect(result.preview).toContain("请选择 😀");
    expect(result.preview).toContain("引用");
    expect(result.preview).toContain("未完成");
    expect(result.preview).not.toContain("相同");
  });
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
  it("keeps inline HTML inside its original sentence", () => {
    const result = render(
      transformContent(
        '你好<b>世界</b>，请看<a href="https://example.org">这里</a>。',
        { format: "markdown" }
      )
    );
    expect(result.querySelectorAll("p")).toHaveLength(1);
    expect(result.textContent?.trim()).toBe("你好世界，请看这里。");
    expect(result.querySelector("strong")?.textContent).toBe("世界");
    expect(result.querySelector("a")?.href).toBe("https://example.org/");
  });
  it("keeps converted HTML blocks inside Markdown lists and quotes", () => {
    const list = render(
      transformContent("- <p>first<br>line</p>\n- second", {
        format: "markdown",
      })
    );
    expect(
      Array.from(list.querySelectorAll("li"), (node) =>
        node.textContent?.trim()
      )
    ).toEqual(["first\nline", "second"]);
    const quote = render(
      transformContent(
        "> <div>\n> <p>quoted</p>\n> <p>second</p>\n> </div>\n> tail",
        { format: "markdown" }
      )
    );
    expect(quote.querySelectorAll("blockquote")).toHaveLength(1);
    expect(quote.querySelector("blockquote")?.textContent).toContain("quoted");
    expect(quote.querySelector("blockquote")?.textContent).toContain("second");
    expect(quote.querySelector("blockquote")?.textContent).toContain("tail");
    expect(Array.from(quote.children).map((node) => node.tagName)).toEqual([
      "BLOCKQUOTE",
    ]);
  });
  it("retains quotation, edit and mathematical semantics in HTML", () => {
    const source =
      '<blockquote><p>引用</p></blockquote><p>x<sup onclick="bad()">2</sup> + H<sub>2</sub>O <del>old</del> <ins>new</ins></p>';
    const result = render(
      transformContent(source, { format: "markdown", purpose: "context" })
    );
    expect(result.querySelector("blockquote")?.textContent?.trim()).toBe(
      "引用"
    );
    for (const [tag, text] of [
      ["sup", "2"],
      ["sub", "2"],
      ["del", "old"],
      ["ins", "new"],
    ])
      expect(result.querySelector(tag)?.textContent).toBe(text);
    expect(result.querySelector("[onclick]")).toBeNull();
    expect(transformContent(source, { format: "text" })).toBe(
      "> 引用\n\nx^(2) + H_(2)O [已删除: old] [新增: new]"
    );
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
  it.each(["think", "analysis"])(
    "applies %s thinking policy inside HTML containers and tables",
    (tag) => {
      const raw = `<${tag.toUpperCase()} mode="raw">secret <b>raw</b>\nline</${tag.toUpperCase()}>`;
      const source = `<div>${raw}<p>body</p></div>`;
      expect(
        transformContent(source, {
          format: "markdown",
          purpose: "context",
          thinkTagNames: [tag],
        })
      ).toContain(raw);
      for (const format of ["markdown", "text"] as const)
        expect(
          transformContent(source, {
            format,
            thinkTagNames: [tag],
            includeReasoning: false,
          }).trim()
        ).toBe("body");
      if (tag === "think") {
        expect(summarizeContent(source, 100)).toBe("body");
        expect(
          summarizeContent(`<div><p>body</p><${tag}>unfinished`, 100)
        ).toBe("body");
        const table = render(
          transformContent(
            `<table><tr><td colspan="2">${raw}body</td></tr></table>`,
            { format: "markdown", includeReasoning: false }
          )
        );
        expect(table.querySelector("td")?.textContent).toBe("body");
      }
    }
  );
  it.each([
    ['<a href="https://exa', 'mple.org">label</a>', "a", "label"],
    ["[lab", "el](https://example.org)", "a", "label"],
    ["[lab", "el][source]\n\n[source]: https://example.org", "a", "label"],
    ["<pre><code>before", "after</code></pre>", "pre", "beforeafter\n"],
    ["```ht", "ml\n<div>sample</div>\n```", "pre", "<div>sample</div>\n"],
  ])(
    "keeps reasoning outside an interrupted syntax construct: %s",
    (before, after, selector, literal) => {
      const message = {
        content: [
          { id: "a", type: "text" as const, text: before },
          { id: "r1", type: "reasoning" as const, text: "first thought" },
          { id: "r2", type: "reasoning" as const, text: "second thought" },
          { id: "b", type: "text" as const, text: after },
        ],
      };
      const result = render(
        readingMessageContent(message, { convertHtmlToMarkdown: true })
      );
      expect(result.querySelector(selector)?.textContent).toBe(literal);
      expect(result.textContent).toContain("first thought");
      expect(result.textContent?.indexOf("first thought")).toBeLessThan(
        result.textContent!.indexOf("second thought")
      );
      if (selector === "a")
        expect(result.querySelector("a")?.href).toBe("https://example.org/");
      const omitted = render(
        readingMessageContent(message, {
          convertHtmlToMarkdown: true,
          includeReasoning: false,
        })
      );
      expect(omitted.querySelector(selector)?.textContent).toBe(literal);
      expect(omitted.textContent).not.toContain("thought");
    }
  );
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
