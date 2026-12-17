// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { parsePreviewEmbeds } from "@/shared/chat/preview-artifacts";

const marker = "【embed::workspace:scene/旧桥 v1.svg】";
it("preserves JS offsets and repeated works across mixed line endings", () => {
  const text = `🌁\r\n  ${marker} \r\n正文\n${marker}`;
  const matches = parsePreviewEmbeds(text);
  expect(matches.map(({ path }) => path)).toEqual([
    "scene/旧桥 v1.svg",
    "scene/旧桥 v1.svg",
  ]);
  expect(matches.map(({ start, end }) => text.slice(start, end))).toEqual([
    `  ${marker} `,
    marker,
  ]);
});

it.each([
  `文本 ${marker}`,
  `${marker} 完`,
  `\`${marker}\``,
  `\`一\n${marker}\n二\``,
  `\`\`\`\`md\n\`\`\`\n${marker}\n\`\`\`\``,
  `~~~\n${marker}\n~~~`,
  `    ${marker}`,
  `> ${marker}`,
  `- 内容\n  ${marker}`,
  `<think>\n${marker}\n</think>`,
  `<div>\n${marker}\n</div>`,
  `<code>\n${marker}\n</code>`,
  `<!--\n${marker}\n-->`,
  `$$\n${marker}\n$$`,
])("only matches the following top-level line: %s", (example) => {
  const text = `${example}\n\n${marker}`;
  expect(parsePreviewEmbeds(text).map((entry) => entry.start)).toEqual([
    text.lastIndexOf(marker),
  ]);
});

it("leaves incomplete markers and unfinished fences alone", () => {
  expect(parsePreviewEmbeds(marker.slice(0, -1))).toEqual([]);
  expect(parsePreviewEmbeds(`~~~md\n${marker}`)).toEqual([]);
});
