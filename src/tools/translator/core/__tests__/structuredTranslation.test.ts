// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { translateStructuredFile } from "../structuredTranslation";
const translate = (
  text: string,
  ext: string,
  fn: (value: string) => string,
  budget = 2000
) =>
  translateStructuredFile(
    text,
    ext,
    budget,
    async (value) => fn(value),
    () => {}
  );

it("translates Markdown prose by range without sending metadata, links or code", async () => {
  const source = [
    "---",
    "key: secret",
    "---",
    "# heading",
    "",
    "- [x] **bold** [label](https://site/path) and `inline`",
    "",
    "> quote",
    "> line",
    "",
    "~~~ts",
    "secret()",
    "~~~",
    "",
    "[ref]: https://domain/",
    "",
    "a [visible][ref] [ref]",
    "",
  ].join("\r\n");
  const sent: string[] = [];
  const result = await translate(
    source,
    "md",
    (s) => {
      sent.push(s);
      return s.toUpperCase();
    },
    48
  );
  expect(result).toBe(
    source.replace(
      /heading|bold|label|and|quote|line(?=\r)|a (?=\[visible)|visible/g,
      (s) => s.toUpperCase()
    )
  );
  expect(sent.join(" ")).not.toMatch(/secret|inline|site|domain|ref/);
});
it("retains subtitle timeline, style, line breaks and spacing when results arrive out of order", async () => {
  const source =
    "7\r\n00:00:01,200 --> 00:00:02,400\r\n <i>hello</i>\r\n{\\an8}world!\r\n\r\n9\r\n00:00:03,000 --> 00:00:05,000\r\nnext\r\n";
  const result = await translate(source, "srt", (s) => {
    expect(s).toBe("[1] hello\n[2] world!\n[3] next");
    return "[2] 世界！\n[3] 下一句\n[1] 你好";
  });
  expect(result).toBe(
    source
      .replace("hello", "你好")
      .replace("world!", "世界！")
      .replace("next", "下一句")
  );
});
it("keeps WebVTT identifiers, settings, style blocks, notes and voice tags local", async () => {
  const source =
    "WEBVTT example\n\nNOTE title\nhello\n\nSTYLE\n::cue { color: red; }\n\nREGION\nid:r1\n\ncue1\n00:01.000 --> 00:02.500 align:start\n<v Anna>hello</v>\n";
  expect(
    await translate(source, "vtt", (s) => {
      expect(s).toBe("[1] hello");
      return "[1] 你好";
    })
  ).toBe(source.replace(">hello<", ">你好<"));
});
it.each([
  "[1] a",
  "[1] a\n[1] b",
  "[1] a\n[2] b\n[3] c",
  "[1] a\n[2] <i>b</i>",
])("rejects invalid subtitle output: %s", async (response) => {
  await expect(
    translate("1\n00:00:00,100 --> 00:00:02,000\na\nb", "srt", () => response)
  ).rejects.toThrow();
});
it("rejects missing cue separators before sending any content", async () => {
  await expect(
    translate(
      "1\n00:00:01,000 --> 00:00:02,000\nhello\n2\n00:00:03,000 --> 00:00:04,000\nworld",
      "srt",
      (s) => s
    )
  ).rejects.toThrow(/第 5 行/);
});
