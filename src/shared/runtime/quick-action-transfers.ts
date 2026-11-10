// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const QUICK_ACTION_TRANSFER_TOOL = "quick-action-transfers";
export const QUICK_ACTION_IMPORT_MAX_BYTES = 8 * 1024 * 1024;
export type QuickActionImportCommand =
  { text: string; filename: string } | { path: string };
export interface QuickActionExportCommand {
  sets: { id: string; expectedRevision: string }[];
  destination: string;
  format: "json" | "zip";
}
export interface QuickActionImportResult {
  id: string;
  name: string;
  revision: string;
}
export interface QuickActionExportResult {
  count: number;
  path: string;
}
/** Flat, portable archive member names; uniqueness is allocated by the writer. */
export function quickActionExportName(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|\x00-\x1f\x80-\x9f]/g, "_")
      .trim()
      .replace(/[. ]+$/g, "")
      .replace(/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i, "_$1")
      .slice(0, 100)
      .replace(/[\uD800-\uDBFF]$/, "")
      .replace(/[. ]+$/g, "") || "快捷操作组"
  ).normalize("NFC");
}
