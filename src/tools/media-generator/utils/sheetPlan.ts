// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import {
  isSheetPlan,
  validAxis,
  validSheetName,
  type SheetPlan,
  type SheetCell,
} from "@/shared/sticker-sheet-plan";
import { builtinSheets, type SheetDraft } from "../sheetPresets";
export const sheetMarker = "【随便表情】";
// Ignore image resolutions such as 1024x1024 when looking for a grid.
const gridSize =
  /(?<!\d)(\d{1,2})\s*(?:[xX×*]|行\s*[，,]?)\s*(\d{1,2})(?!\d)(?:\s*列)?/;
export function readGrid(text: string) {
  const match = text.match(gridSize);
  if (!match) return;
  return { rows: Number(match[1]), cols: Number(match[2]) };
}
export function gridConflict(text: string, draft?: SheetPlan) {
  const size = readGrid(text);
  return (
    !!size && !!draft && (size.rows !== draft.rows || size.cols !== draft.cols)
  );
}
export function gridText(text: string, plan: SheetPlan) {
  return gridConflict(text, plan)
    ? text.replace(gridSize, plan.rows + "×" + plan.cols)
    : text;
}
export function emptySheet(rows = 3, cols = 3): SheetDraft {
  if (!validAxis(rows) || !validAxis(cols)) throw Error("行列数须为 1 到 12");
  return {
    title: "自定义",
    rows,
    cols,
    lettering: "none",
    background: "solid",
    color: "#72d6ae",
    cells: Array.from({ length: rows * cols }, () => ({
      name: "",
      description: "",
    })),
  };
}
export function snapshot({
  rows,
  cols,
  lettering,
  background,
  color,
  cells,
}: SheetPlan): SheetPlan {
  return {
    rows,
    cols,
    lettering,
    background,
    color,
    cells: cells.map((c) => ({ ...c })),
  };
}
export function draftOf(plan: SheetPlan, title = "上次生成"): SheetDraft {
  return { ...snapshot(plan), title };
}
export function coordinate(i: number, cols: number) {
  return Math.floor(i / cols) + ":" + (i % cols);
}
export function resizeSheet(draft: SheetDraft, rows: number, cols: number) {
  const hidden = { ...draft.hidden };
  draft.cells.forEach((c, i) => (hidden[coordinate(i, draft.cols)] = c));
  const cells = emptySheet(rows, cols).cells.map((blank, i) => {
    const key = coordinate(i, cols);
    const cell = hidden[key] ?? blank;
    delete hidden[key];
    return cell;
  });
  return { ...draft, rows, cols, cells, hidden };
}
export function fillSheet(draft: SheetDraft, replace = false) {
  const keep = (c: SheetCell) => c.locked || (!replace && c.name.trim());
  const used = new Set(
    draft.cells.filter(keep).map((c) => c.name.trim().toLowerCase())
  );
  const pool = builtinSheets
    .flatMap((p) => p.cells)
    .filter((c) => {
      const key = c.name.toLowerCase();
      if (used.has(key)) return false;
      used.add(key);
      return true;
    });
  for (const [i, c] of draft.cells.entries()) {
    if (keep(c)) continue;
    const [pick] = pool.splice(Math.floor(Math.random() * pool.length), 1);
    draft.cells[i] = pick
      ? {
          name: pick.name,
          description: pick.description,
          ...(draft.lettering === "caption"
            ? { caption: pick.caption ?? pick.name }
            : {}),
        }
      : { name: "", description: "" };
  }
}
export function nameIssues(names: (string | undefined)[]) {
  const seen = new Map<string, number>(),
    issues = new Map<number, string>();
  names.forEach((value, i) => {
    if (value === undefined) return;
    const name = value.trim(),
      key = name.toLowerCase();
    if (!name) issues.set(i, "待填");
    else if (!validSheetName(name))
      issues.set(
        i,
        "名称限 80 字，请用文字、数字、下划线或短横线，避开系统保留名"
      );
    else if (seen.has(key)) {
      issues.set(i, "重名");
      issues.set(seen.get(key)!, "重名");
    } else seen.set(key, i);
  });
  return issues;
}
export function assembleSheet(text: string, plan: SheetPlan) {
  if (!isSheetPlan(plan) || nameIssues(plan.cells.map((c) => c.name)).size)
    throw Error("请检查宫格中待填、重名或无效的名称");
  const { rows, cols, cells, lettering, background, color } = plan;
  return [
    gridText(text, plan).split(sheetMarker).join("").trim(),
    "绘制同一个角色的聊天表情，如有角色参考图，保持其外貌、服饰与配色一致。",
    "只输出一张图，严格分为 " +
      rows +
      " 行 " +
      cols +
      " 列等大区域，从上到下、每行从左到右排列。每格主体完整居中，四周留白，手势、翅翼与气泡均在格内。",
    ...cells.map(
      (c, i) =>
        "第" +
        (Math.floor(i / cols) + 1) +
        "行第" +
        ((i % cols) + 1) +
        "列：" +
        (c.description.trim() || c.name.trim()) +
        (lettering === "caption" && c.caption?.trim()
          ? "，画面文字：" + JSON.stringify(c.caption)
          : "")
    ),
    lettering === "caption"
      ? "只绘制逐格明确指定的画面文字，其余格无字。"
      : "所有格子均无字。",
    background === "transparent"
      ? "输出带真实 Alpha 通道的透明图，贴纸外的空白区域完全透明，主体和描边保持不透明。不要画棋盘格、底板或投影。"
      : "统一平整的纯色背景 " + (color || "#72d6ae") + "，无渐变和投影。",
    "成品不画格线、编号、素材名或水印。",
  ]
    .filter(Boolean)
    .join("\n");
}
