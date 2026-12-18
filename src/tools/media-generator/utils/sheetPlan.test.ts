// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { builtinSheets } from "../sheetPresets";
import {
  resizeSheet,
  gridText,
  draftOf,
  fillSheet,
  assembleSheet,
  emptySheet,
} from "./sheetPlan";
import { parseProposal, planningGrid } from "./sheetPlanner";
it("keeps output resolution independent when resolving conflicting dimensions", () => {
  const text = "1024x1024，2 行 4 列【随便表情】";
  const d = planningGrid(text);
  expect([d.rows, d.cols]).toEqual([2, 4]);
  expect(gridText(text, emptySheet())).toBe("1024x1024，3×3【随便表情】");
});
it("preserves coordinates across rectangular resize and uses only explicit lettering", () => {
  const sheet = draftOf(builtinSheets[6]);
  const rect = resizeSheet(sheet, 2, 4);
  rect.cells[4].caption = "OK!";
  expect(assembleSheet("冬天", rect)).toContain(
    "第2行第1列：" + sheet.cells[4].description + '，画面文字："OK!"'
  );
  rect.lettering = "none";
  expect(assembleSheet("冬天", rect)).not.toContain("OK!");
  expect(
    resizeSheet(resizeSheet(rect, 2, 2), 4, 4).cells.map((c) => c.name)
  ).toEqual(sheet.cells.map((c) => c.name));
});
it("keeps locks and draws unique names until exhausted", () => {
  const d = emptySheet(12, 12);
  d.cells[5] = { ...builtinSheets[0].cells[0], locked: true };
  fillSheet(d, true);
  const names = d.cells.map((c) => c.name).filter(Boolean);
  expect(new Set(names).size).toBe(names.length);
  expect(names.length).toBeLessThan(144);
  expect(d.cells[5].name).toBe("探头");
  expect(names.length).toBe(
    new Set(builtinSheets.flatMap((p) => p.cells.map((c) => c.name))).size
  );
});
it("merges only requested coordinates and reports gaps, collisions and out-of-bounds suggestions", () => {
  const d = planningGrid("冬季4×4【随便表情】");
  for (const i of [0, 1, 5, 10, 15])
    d.cells[i] = { ...builtinSheets[0].cells[i], locked: true };
  const cells = d.cells
    .flatMap((c, i) =>
      c.locked
        ? []
        : [
            {
              row: 1 + Math.floor(i / 4),
              col: 1 + (i % 4),
              name: "新" + i,
              description: "动作",
            },
          ]
    )
    .reverse();
  const result = parseProposal(
    JSON.stringify({
      prompt: "冬天",
      cells: [...cells, { row: 1, col: 1, name: "覆盖" }],
    }),
    d
  );
  expect(result.problems).toEqual([]);
  expect(result.draft.cells[5]).toEqual(d.cells[5]);
  expect(result.draft.cells[6].name).toBe("新6");
  const bad = parseProposal(
    JSON.stringify({
      prompt: "冬天",
      cells: [
        ...cells.slice(1),
        cells[1],
        { row: 5, col: 1, name: "错位" },
        { row: 4, col: 3, name: "探头" },
      ],
    }),
    d
  );
  expect(bad.problems.join()).toMatch(/重复返回/);
  expect(bad.problems.join()).toMatch(/越界/);
  expect(bad.problems.join()).toMatch(/重名/);
  expect(
    parseProposal(JSON.stringify({ prompt: "冬天", cells: cells.slice(1) }), d)
      .problems
  ).toEqual(["4 行 3 列：未返回"]);
  expect(d.cells[6].name).toBe("");
});
