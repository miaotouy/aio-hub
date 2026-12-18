// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { validAxis } from "@/shared/sticker-sheet-plan";
import type { SheetDraft } from "../sheetPresets";
import {
  emptySheet,
  gridText,
  nameIssues,
  readGrid,
  resizeSheet,
  sheetMarker,
  snapshot,
} from "./sheetPlan";
export function planningGrid(
  text: string,
  draft?: SheetDraft,
  useTextSize = false
) {
  const size = readGrid(text);
  if (draft && (!size || !useTextSize)) return { ...draft, ...snapshot(draft) };
  const { rows, cols } = size ?? { rows: 3, cols: 3 };
  if (!validAxis(rows) || !validAxis(cols))
    throw Error("请指定 1 到 12 行、1 到 12 列的宫格");
  return draft
    ? resizeSheet(draft, rows, cols)
    : { ...emptySheet(rows, cols), title: "表情规划" };
}
export function plannerPrompt(grid: SheetDraft, text: string, lang?: string) {
  const cells = grid.cells.map((c, i) => ({
    ...c,
    row: Math.floor(i / grid.cols) + 1,
    col: (i % grid.cols) + 1,
  }));
  return [
    "为同一角色规划聊天表情，优化公共绘画正文，主题：" +
      gridText(text, grid).split(sheetMarker).join(""),
    "固定 " +
      grid.rows +
      " 行 " +
      grid.cols +
      " 列。已有格子：" +
      JSON.stringify(cells),
    "仅返回未锁定的坐标，每格一次，坐标从 1 开始。保留锁定项与用户指定的画面原文。name 为互不重名的中文素材短名，仅用文字数字、下划线或短横线。description 具体描述不同的姿势、动作和神情。",
    grid.lettering === "caption"
      ? "caption 为简短画面文字。"
      : "无字，caption 留空。",
    lang
      ? "仅将 prompt 和 description 翻译为 " + lang + "，保留素材名和画面原文。"
      : "",
    '仅输出 JSON，prompt 只写公共正文，省去逐格内容、行列规格和占位标记。格式：{"prompt":"…","cells":[{"row":1,"col":1,"name":"…","description":"…","caption":""}]}',
  ].join("\n");
}
export function parseProposal(raw: string, grid: SheetDraft) {
  const draft = { ...grid, ...snapshot(grid) };
  const problems: string[] = [];
  const body = raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "");
  let result;
  try {
    result = JSON.parse(body);
  } catch {
    return {
      draft,
      problems: ["未收到完整的宫格清单"],
      prompt: /^[{\[]/.test(body) ? "" : body,
    };
  }
  if (!Array.isArray(result?.cells)) problems.push("缺少格子清单");
  const prompt =
    typeof result?.prompt === "string"
      ? result.prompt.split(sheetMarker).join("").trim()
      : "";
  if (!prompt) problems.push("缺少公共正文");
  const seen = new Set<number>();
  for (const item of Array.isArray(result?.cells) ? result.cells : []) {
    const { row, col, name, description, caption } = item ?? {};
    if (
      !validAxis(row) ||
      !validAxis(col) ||
      row > grid.rows ||
      col > grid.cols
    ) {
      problems.push("坐标越界：" + row + "×" + col);
      continue;
    }
    const i = (row - 1) * grid.cols + col - 1,
      original = grid.cells[i];
    if (original.locked) continue;
    if (seen.has(i)) {
      problems.push(row + " 行 " + col + " 列重复返回");
      continue;
    }
    seen.add(i);
    draft.cells[i] = {
      name: typeof name === "string" ? name.trim() : "",
      description: typeof description === "string" ? description.trim() : "",
      caption:
        original.caption ?? (typeof caption === "string" ? caption : undefined),
    };
  }
  const issues = nameIssues(draft.cells.map((c) => c.name));
  draft.cells.forEach((c, i) => {
    const problem = !c.locked && !seen.has(i) ? "未返回" : issues.get(i);
    if (problem)
      problems.push(
        Math.floor(i / grid.cols) +
          1 +
          " 行 " +
          ((i % grid.cols) + 1) +
          " 列：" +
          problem
      );
  });
  return { prompt, draft, problems };
}
