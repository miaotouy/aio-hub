// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Config } from "dompurify";
export interface ExtractionLogger {
  debug(message: string, details?: unknown): void;
  info(message: string, details?: unknown): void;
  warn(message: string, details?: unknown): void;
  error(message: string, details?: unknown): void;
}
/** One parsing realm per owner. Parsing and sanitization never execute page code. */
export interface ExtractionPorts {
  parse(source: string, type: DOMParserSupportedType): Document;
  sanitize(source: string, options: Config): string;
  createModuleLogger(module: string): ExtractionLogger;
}
