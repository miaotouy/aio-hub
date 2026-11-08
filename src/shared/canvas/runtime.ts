// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export interface CanvasRuntimeError {
  id: string;
  canvasId: string;
  sessionId: string;
  level: "error" | "warn" | "info";
  message: string;
  filename?: string;
  lineno?: number;
  colno?: number;
  stack?: string;
  timestamp: number;
  stale: boolean;
}
export type CanvasRuntimeReport = Pick<
  CanvasRuntimeError,
  "level" | "message" | "filename" | "lineno" | "colno" | "stack"
>;
export interface CanvasPreviewSession {
  id: string;
  canvasId: string;
  revision: string;
}
export interface CanvasRuntimeSnapshot {
  revision: string;
  errors: CanvasRuntimeError[];
}
