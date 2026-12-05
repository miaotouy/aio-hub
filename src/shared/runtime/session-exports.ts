// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionReference } from "./session-transfers";
import type { SessionReadingOptions } from "../chat/session-reading";
export const SESSION_EXPORT_TOOL = "session-exports";
export type SessionExportFormat =
  "markdown" | "text" | "json" | "raw" | "backup";
export interface SessionPreviewCommand {
  session: SessionReference;
  /** The chosen reading position is presentation state over the saved tree. */
  activeLeafId?: string;
  format: SessionExportFormat;
  options: SessionReadingOptions;
  /** Presentation values are fixed for the displayed preview and the subsequent save. */
  exportedAt: string;
  timezone: string;
}
export interface SessionPreviewResult {
  previewId: string;
  content: string;
  digest: string;
}
export interface SessionSaveCommand {
  previewId: string;
  destination: string;
  expectedDigest: string;
}
export interface SessionSaveResult {
  path: string;
  bytes: number;
}
