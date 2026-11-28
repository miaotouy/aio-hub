// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import type { MessagePart } from "@aiohub/llm-core";
import type { AstNode } from "../../../../shared/rich-text/types";
import { CustomParser } from "../CustomParser";
import { planOrderedMarkdown } from "../orderedMarkdown";

const text = (id: string, text: string): MessagePart => ({
  id,
  type: "text",
  text,
});
const thought: MessagePart = {
  id: "r",
  type: "reasoning",
  text: "separate collapsible thought",
};
const compose = (left: string, right: string) =>
  planOrderedMarkdown([text("a", left), thought, text("b", right)]);
const parse = (source: string) => new CustomParser().parse(source);
const walk = (nodes: AstNode[]): AstNode[] =>
  nodes.flatMap((node) => [node, ...walk(node.children ?? [])]);

it("uses one Markdown region for adjacent content blocks", () => {
  const regions = planOrderedMarkdown([
    text("a", "**he"),
    text("b", "llo**"),
    thought,
  ]);
  expect(regions).toEqual([
    { ...text("a", "**hello**"), partIds: ["a", "b"] },
    { ...thought, partIds: ["r"] },
  ]);
  expect(
    walk(parse(regions[0].text)).some((node) => node.type === "strong")
  ).toBe(true);
});

it("splits a code fence at the reasoning anchor, preserving raw characters and language on either side", () => {
  const [a, r, b] = compose(
    "```js\nconst s = '",
    "```';\nconsole.log(s);\n```\n\nafter"
  );
  expect(r).toMatchObject(thought);
  expect(parse(a.text)[0]).toMatchObject({
    type: "code_block",
    props: { language: "js", content: "const s = '" },
  });
  expect(parse(b.text).map(({ type }) => type)).toEqual([
    "code_block",
    "paragraph",
  ]);
  expect(parse(b.text)[0]).toMatchObject({
    type: "code_block",
    props: { language: "js", content: "```';\nconsole.log(s);" },
  });
});

it("shares forward references and continues ordered-list numbering across item anchors", () => {
  const [a, , b] = compose(
    "4. [documentation][source]\n",
    "1. second\n\n[source]: https://example.test/docs"
  );
  expect(
    walk(parse(a.text)).find((node) => node.type === "link")?.props.href
  ).toBe("https://example.test/docs");
  expect(parse(a.text)[0]).toMatchObject({ type: "list", props: { start: 4 } });
  expect(parse(b.text)[0]).toMatchObject({ type: "list", props: { start: 5 } });
});

it("links VSearch citations across reasoning regions without duplicating the visible sources", () => {
  const source =
    '[cite: 1] The "A & B" guide: https://example.test/docs?a=1&b=2';
  const [a, , b] = compose("See [cite: 1].\n\n", source);
  expect(
    walk(parse(a.text)).filter((node) => node.type === "link")
  ).toMatchObject([
    {
      props: {
        href: "https://example.test/docs?a=1&b=2",
        title: 'The "A & B" guide',
      },
      children: [{ props: { content: "[1]" } }],
    },
  ]);
  expect(
    walk(parse(b.text)).filter((node) => node.type === "link")
  ).toHaveLength(1);
  const [pending] = planOrderedMarkdown(
    [text("a", "See [cite: 1].\n\n"), thought, text("b", source)],
    { isStreaming: true }
  );
  expect(walk(parse(pending.text)).some((node) => node.type === "link")).toBe(
    false
  );
});

it("renders indivisible Mermaid and HTML blocks before reasoning anchored inside them", () => {
  const [a, r, b] = compose("```mermaid\ngraph TD\nA", "-->B\n```\n\nAfter");
  expect(parse(a.text)).toMatchObject([
    { type: "mermaid", props: { content: "graph TD\nA-->B" } },
  ]);
  expect(r).toMatchObject(thought);
  expect(b.text.trim()).toBe("After");
  const [html, thinking, after] = compose(
    "<div>Part ",
    "one</div>\n\nPart two"
  );
  expect(html.text.trim()).toBe("<div>Part one</div>");
  expect(thinking).toMatchObject(thought);
  expect(after.text.trim()).toBe("Part two");
});
