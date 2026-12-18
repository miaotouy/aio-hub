// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
export interface SheetCell {
  name: string;
  description: string;
  caption?: string;
  locked?: boolean;
}
export interface SheetPlan {
  rows: number;
  cols: number;
  cells: SheetCell[];
  lettering: "none" | "caption";
  background: "solid" | "transparent";
  color?: string;
}
/** Stored beside request parameters, never part of the provider payload. */
export interface SheetRecord {
  sheetPlan?: SheetPlan;
  editablePrompt?: string;
}
export function validAxis(value: number) {
  return Number.isInteger(value) && value >= 1 && value <= 12;
}
export function isSheetPlan(plan?: SheetPlan): plan is SheetPlan {
  return (
    !!plan &&
    validAxis(plan.rows) &&
    validAxis(plan.cols) &&
    Array.isArray(plan.cells) &&
    plan.cells.length === plan.rows * plan.cols &&
    plan.cells.every(
      (c) =>
        typeof c?.name === "string" &&
        typeof c.description === "string" &&
        (c.caption === undefined || typeof c.caption === "string")
    )
  );
}
export const validSheetName = (name: string) =>
  /^[\p{L}\p{N}_-]{1,80}$/u.test(name) &&
  !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(name);
