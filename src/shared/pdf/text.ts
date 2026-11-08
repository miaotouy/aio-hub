// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const PDF_TEXT_MAX_PAGES = 10_000;
export const PDF_TEXT_MAX_BYTES = 16 * 1024 * 1024;
export const PDF_PAGE_SEPARATOR = "\n--- 分页 ---\n";
export interface PdfTextResult {
  text: string;
  pageCount: number;
}
