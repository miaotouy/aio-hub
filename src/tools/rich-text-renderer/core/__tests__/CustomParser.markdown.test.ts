// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { describe, expect, it } from "vitest";
import { CustomParser } from "../CustomParser";
import type { AstNode } from "../../../../shared/rich-text/types";
import { actionButtonTestPreset } from "../../presets/action-button-test";

function flatten(nodes: AstNode[]): AstNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);
}
function text(nodes: AstNode[]): string {
  return flatten(nodes)
    .filter((node) => node.type === "text")
    .map((node) => node.props.content)
    .join("");
}
const parse = (input: string) => new CustomParser().parse(input);

describe("VSearch citations", () => {
  it("renders adjacent citations using source titles and keeps the source lines visible", () => {
    const ast = parse(
      [
        "正文 [cite: 1][cite: 2] 和 [cite: 3]。",
        "",
        "**参考来源**",
        "[cite: 1] 官方文档: https://example.test/docs?a=1&b=2",
        "- [cite: 2] [操作指南](https://example.test/guide)",
      ].join("\n")
    );
    const links = flatten(ast[0].children ?? []).filter(
      (node) => node.type === "link"
    );
    expect(links.map((node) => [text([node]), node.props])).toEqual([
      ["[1]", { href: "https://example.test/docs?a=1&b=2", title: "官方文档" }],
      ["[2]", { href: "https://example.test/guide", title: "操作指南" }],
    ]);
    expect(text([ast[0]])).toContain("[cite: 3]");
    expect(text(ast.slice(1))).toContain("[cite: 1] 官方文档:");
    expect(text(ast.slice(1))).toContain("[cite: 2] 操作指南");
  });

  it("keeps conflicting numbers literal and ignores sources quoted in code", () => {
    const ast = parse(
      [
        "正文 [cite: 1]、[cite: 2]，示例 `[cite: 3]`，还有 [cite: 3]。",
        "",
        "[cite: 1] 来源 A: https://one.test/",
        "[cite: 1] 来源 B: https://two.test/",
        "[cite: 2] 无效来源: javascript:alert(1)",
        "[cite: 3] 文档: https://docs.test/",
        "",
        "```md",
        "[cite: 3] 代码示例: https://code.test/",
        "```",
        "",
        "<pre>",
        "[cite: 3] HTML 代码示例: https://code.test/",
        "</pre>",
      ].join("\n")
    );
    const body = flatten(ast[0].children ?? []);
    expect(
      body.filter((node) => node.type === "link").map((node) => node.props.href)
    ).toEqual(["https://docs.test/"]);
    expect(text([ast[0]])).toContain("[cite: 1]、[cite: 2]");
    expect(
      body.find((node) => node.type === "inline_code")?.props.content
    ).toBe("[cite: 3]");
  });
});

describe("Markdown content preservation", () => {
  // HTML code examples own VCP-looking delimiters; following content resumes normal parsing.
  it.each([
    ["<code>", "</code>"],
    ['<p>它连 <code class="example">', "</code> 本来就是正文</p>"],
    ['<span style="color: red"><code>', "</code> 后文</span>"],
    ["<CODE><span>", "</span></CODE >"],
  ])("keeps a VCP request marker literal inside %s", (open, close) => {
    const marker = "<<<[TOOL_REQUEST]>>>";
    const request = `${marker}tool_name:「始」outside「末」<<<[END_TOOL_REQUEST]>>>`;
    const ast = parse(`前文 ${open}${marker}${close} 后文 ${request}`);
    const all = flatten(ast);
    const code = all.find(
      (node) => node.type === "generic_html" && node.props.tagName === "code"
    )!;
    expect(code).toBeDefined();
    expect(text(code.children ?? [])).toBe(marker);
    expect(text(ast)).toContain("后文");
    expect(
      all.filter((node) => node.type === "vcp_tool").map((node) => node.props)
    ).toMatchObject([{ tool_name: "outside", closed: true }]);
  });

  it("preserves pending and multiline HTML code examples as literal protocol text", () => {
    const content =
      "<<<[TOOL_REQUEST]>>>\ntool_name:「始」example「末」\n<<<[END_TOOL_REQUEST]>>>";
    for (const ending of ["", "</code> 后文"]) {
      const ast = parse(`<code>${content}${ending}`);
      const code = flatten(ast).find(
        (node) => node.type === "generic_html" && node.props.tagName === "code"
      )!;
      expect(text(code.children ?? [])).toBe(content.replace(/\n/g, ""));
      expect(
        flatten(ast).filter((node) => node.type === "vcp_tool")
      ).toHaveLength(0);
      if (ending) expect(text(ast)).toContain("后文");
    }
  });

  it.each(["c++", "c#", "objective-c"])(
    "keeps %s language information out of code content",
    (language) => {
      const [node] = parse(
        "\x60\x60\x60" + language + " extra metadata\nint n = 1;\n\x60\x60\x60"
      );
      expect(node.type).toBe("code_block");
      expect(node.props).toMatchObject({
        language,
        content: "int n = 1;",
        closed: true,
      });
    }
  );

  it.each(["\x60", "~"])(
    "keeps shorter %s fences inside the outer block and preserves following text",
    (marker) => {
      const input =
        marker.repeat(4) +
        "md\n" +
        marker.repeat(3) +
        "\ninside\n" +
        marker.repeat(3) +
        "\n" +
        marker.repeat(4) +
        "\nafter";
      const ast = parse(input);
      expect(ast.map((node) => node.type)).toEqual(["code_block", "paragraph"]);
      expect(ast[0].props).toMatchObject({
        language: "md",
        content: marker.repeat(3) + "\ninside\n" + marker.repeat(3),
        closed: true,
      });
      expect(text([ast[1]])).toBe("after");
    }
  );

  it("requires a matching fence-only closing line and handles empty/unclosed blocks", () => {
    expect(parse("~~~js\n~~~suffix\n\x60\x60\x60\n~~~")[0].props).toMatchObject(
      { content: "~~~suffix\n\x60\x60\x60", closed: true }
    );
    expect(parse("~~~\n~~~")[0].props).toMatchObject({
      content: "",
      closed: true,
    });
    expect(parse("~~~js\nbody")[0].props).toMatchObject({
      content: "body",
      closed: false,
    });
    expect(
      parse("\x60\x60\x60 a \x60\x60 b \x60\x60\x60")[0].children?.[0].type
    ).toBe("inline_code");
  });

  // Closing lines must preserve indentation, CR characters and Unicode line separators.
  it("preserves fenced source while rejecting inline and over-indented closing candidates", () => {
    const source =
      "  ~~~~txt\n  first\n     ~~~~suffix\n      ~~~~\n  ~~~~\rjunk\n  ~~~~\u2028\n     ~~~~~\t\r\nafter";
    const [code, following] = parse(source);
    expect(code.props).toMatchObject({
      content: "first\n   ~~~~suffix\n    ~~~~\n~~~~\rjunk\n~~~~\u2028",
      closed: true,
    });
    expect(text([following])).toBe("after");
  });

  it("keeps multiple paragraphs and nested lists within their parent list item", () => {
    const ast = parse(
      "- first\n\n  continuation\n\n  - child\n\n- second\n\noutside"
    );
    expect(ast.map((node) => node.type)).toEqual(["list", "paragraph"]);
    const items = ast[0].children!;
    expect(items).toHaveLength(2);
    expect(items[0].children?.map((node) => node.type)).toEqual([
      "paragraph",
      "paragraph",
      "list",
    ]);
    expect(text(items[0].children!)).toBe("firstcontinuationchild");
    expect(text([items[1]])).toBe("second");
    expect(text([ast[1]])).toBe("outside");
  });

  it("retains the first ordered-list number and paragraph-internal visible line breaks", () => {
    const [list] = parse("3. third\n4. fourth");
    expect(list.props).toMatchObject({ ordered: true, start: 3 });
    expect(list.children).toHaveLength(2);
    expect(
      parse("first\nsecond")[0].children?.map((node) => node.type)
    ).toEqual(["text", "hard_break", "text"]);
  });

  it("decodes named/numeric entities once as text while preserving escaped and code literals", () => {
    expect(
      text(parse("&amp; &#35; &#x4e2d; &NotEqualTilde; &unknown; &#0;"))
    ).toBe("& # 中 ≂̸ &unknown; �");
    expect(text(parse("\\&amp; &amp;amp; &lt;script&gt;"))).toBe(
      "&amp; &amp; <script>"
    );
    expect(text(parse("<div>&amp;lt; &#35;</div>"))).toBe("&lt; #");
    expect(text(parse("<pre>&amp;lt;</pre>"))).toBe("&lt;");
    const think = parse("<think>&lt;div&gt; &amp;</think>").find(
      (node) => node.type === "llm_think"
    );
    expect(think?.props.rawContent).toBe("&lt;div&gt; &amp;");
    expect(parse("\x60&amp; &#35;\x60")[0].children?.[0].props).toMatchObject({
      content: "&amp; &#35;",
    });
    expect(parse("~~~\n&amp; &#35;\n~~~")[0].props).toMatchObject({
      content: "&amp; &#35;",
    });
  });
});

describe("Markdown reference links", () => {
  it("resolves forward/full/collapsed/shortcut references with normalized labels", () => {
    const ast = parse('[visible][ID] [id][] [id]\n\n[id]: /url "title"');
    const links = flatten(ast).filter((node) => node.type === "link");
    expect(links).toHaveLength(3);
    for (const link of links)
      expect(link.props).toEqual({ href: "/url", title: "title" });
    expect(text(ast)).toBe("visible id id");
  });

  it("supports reference images and multiline destinations/titles", () => {
    const ast = parse("![alt][asset]\n\n[asset]:\n  /image.png\n  'caption'");
    const image = flatten(ast).find((node) => node.type === "image");
    expect(image?.props).toEqual({
      src: "/image.png",
      alt: "alt",
      title: "caption",
    });
  });

  it.each([
    ['[id]: /url "single"', "single"],
    ["[id]: /url\n  'next line'", "next line"],
    ['[id]: /url "first\nsecond"', "first\nsecond"],
    ["[id]: /url (first\nsecond)", "first\nsecond"],
    ['[id]: /url "first\n \nsecond"', null],
    ['[id]: /url\n\n"separate paragraph"', ""],
  ])("preserves title boundaries in %j", (definition, title) => {
    const ast = parse("[id]\n\n" + definition);
    const link = flatten(ast).find((node) => node.type === "link");
    if (title === null) {
      expect(link).toBeUndefined();
      expect(text(ast)).toContain("[id]");
      expect(text(ast)).toContain("second");
    } else {
      expect(link?.props).toEqual({ href: "/url", title });
      if (title === "") expect(text(ast)).toContain("separate paragraph");
    }
  });

  it("keeps first definitions, isolates parse calls, and leaves unresolved text literal", () => {
    const parser = new CustomParser();
    const ast = parser.parse("[id]: /first\n[id]: /second\n\n[id]");
    expect(
      flatten(ast).find((node) => node.type === "link")?.props
    ).toMatchObject({ href: "/first" });
    expect(text(parser.parse("[id] [missing][x]"))).toBe("[id] [missing][x]");
    expect(
      flatten(parser.parse("~~~\n[id]: /fake\n~~~\n\n[id]")).filter(
        (node) => node.type === "link"
      )
    ).toHaveLength(0);
  });

  it("preserves unsafe definitions as text rather than introducing executable reference links", () => {
    const ast = parse("[id]: javascript:alert(1)\n\n[id]");
    expect(flatten(ast).filter((node) => node.type === "link")).toHaveLength(0);
    expect(text(ast)).toContain("[id]: javascript:alert(1)");
  });
});

// Protect project extensions exposed by the tester's own presets.
describe("project preset compatibility", () => {
  it("keeps action labels and payloads stable across formatted HTML", () => {
    const buttons = flatten(parse(actionButtonTestPreset.content)).filter(
      (node) => node.type === "action_button"
    );
    expect(
      buttons
        .filter((node) => String(node.props.content).startsWith("skill:"))
        .map((node) => ({
          label: node.props.label,
          content: node.props.content,
        }))
    ).toEqual([
      { label: "⚔️重斩", content: "skill:slash" },
      { label: "🛡️防御", content: "skill:guard" },
      { label: "🌿治愈", content: "skill:heal" },
    ]);
    const [paragraph] = parse("<p><strong>one</strong> <em>two</em></p>");
    expect(text([paragraph])).toBe("one two");
  });

  it("keeps footnote source visible and distinct from ordinary numbered references", () => {
    const ast = parse("[1]: /one\n\n[^1]: note\n\n[1] [^1]");
    const links = flatten(ast).filter((node) => node.type === "link");
    expect(
      links.map((node) => ({ href: node.props.href, text: text([node]) }))
    ).toEqual([{ href: "/one", text: "1" }]);
    expect(text(ast)).toBe("[^1]: note1 [^1]");
  });

  it("preserves extension delimiters when resolving reference labels", () => {
    const ast = parse(
      "[a^b] [a~b] [***a***]\n\n[a^b]: /sup\n[a~b]: /sub\n[***a***]: /triple\n[ab]: /other"
    );
    expect(
      flatten(ast)
        .filter((node) => node.type === "link")
        .map((node) => node.props.href)
    ).toEqual(["/sup", "/sub", "/triple"]);
  });
});

// Badge normalization must preserve ordinary hard breaks inside retained list subtrees.
it("joins adjacent list badges while preserving separators and ordinary hard breaks", () => {
  const ast = parse(
    "- [one](/a)  \n  [two](/b) •  \n  ![badge](/img)\n\n" +
      "- [one](/a) longer  \n  [two](/b)\n\n  ordinary  \n  text"
  );
  const paragraphs = flatten(ast).filter((node) => node.type === "paragraph");
  expect(
    paragraphs.map((node) => node.children?.map((child) => child.type))
  ).toEqual([
    ["link", "link", "text", "image"],
    ["link", "text", "hard_break", "link"],
    ["text", "hard_break", "text"],
  ]);
  expect(text(ast)).toBe("onetwo •  one longer  twoordinary  text");
});

// Dollar prices must keep their text and HTML structure while ordinary math remains usable.
describe("inline math boundaries", () => {
  it("preserves dollar amounts and emphasis in HTML pricing cells", () => {
    const ast = parse(
      "<table><tbody><tr><td>缓存 <strong>¥0.02/M</strong>（~$0.0028）</td>" +
        "<td>缓存最低 <strong>$0.0039/M</strong>，未命中输入最低 <strong>$0.038/M</strong></td>" +
        "</tr></tbody></table>"
    );
    const nodes = flatten(ast);
    expect(text(ast)).toBe(
      "缓存 ¥0.02/M（~$0.0028）缓存最低 $0.0039/M，未命中输入最低 $0.038/M"
    );
    expect(
      nodes
        .filter(
          (node) =>
            node.type === "generic_html" && node.props.tagName === "strong"
        )
        .map((node) => text([node]))
    ).toEqual(["¥0.02/M", "$0.0039/M", "$0.038/M"]);
    expect(nodes.filter((node) => node.type === "katex_inline")).toHaveLength(
      0
    );
  });

  it.each([
    ["$5 and $10", "$5 and $10"],
    [
      "$0.0039/M，未命中输入最低 $0.038/M",
      "$0.0039/M，未命中输入最低 $0.038/M",
    ],
    ["<p>$left</p><p>right$</p>", "$leftright$"],
    ["<p>$left<!-- boundary -->right$</p>", "$leftright$"],
    ["$ spaced $", "$ spaced $"],
  ])(
    "preserves literal text across non-math dollar boundaries in %s",
    (input, expected) => {
      expect(text(parse(input))).toBe(expected);
    }
  );

  it.each(["x+1", "2+2", "5", "x < y", "x > y", String.raw`\text{cost: \$5}`])(
    "preserves valid inline math %s inside HTML",
    (formula) => {
      const ast = parse("<p><strong>$" + formula + "$</strong></p>");
      expect(
        flatten(ast).find((node) => node.type === "katex_inline")?.props.content
      ).toBe(formula);
    }
  );
});
