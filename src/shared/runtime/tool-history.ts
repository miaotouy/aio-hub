// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export type HistoryModule = "smart-ocr" | "color-picker";
export interface HistoryItem {
  id: string;
  assetId: string;
  [key: string]: unknown;
}
export interface HistoryIndex<T = HistoryItem> {
  version: string;
  records: T[];
}
export type HistoryCommand = { module: HistoryModule } & (
  | { action: "list" }
  | { action: "read" | "delete"; id: string }
  | { action: "add"; record: object; item: object }
  | { action: "update"; id: string; updates: object; itemUpdates?: object }
  | { action: "clear" }
);
export const TOOL_HISTORY_METHOD = "toolHistory.call";
