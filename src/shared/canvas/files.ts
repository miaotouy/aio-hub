// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { CanvasFileNode } from "./types";
import type { CanvasMetadata } from "./metadata";
export interface CanvasFileSnapshot {
  canvasId: string;
  path: string;
  content: string | null;
  revision: string;
}
export type CanvasCandidateStatus =
  | "restored"
  | "pending"
  | "applied"
  | "denied"
  | "cancelled"
  | "conflict"
  | "interrupted";
export interface CanvasCandidate {
  id: string;
  taskId: string;
  canvasId: string;
  path: string;
  before: CanvasFileSnapshot;
  after: string;
  createdAt: number;
  status: CanvasCandidateStatus;
  error?: string;
}
export interface CanvasFileReceipt {
  candidateId: string;
  file: Omit<CanvasFileSnapshot, "content">;
}
export interface CanvasFileState {
  revision: string;
  metadata: CanvasMetadata;
  files: CanvasFileNode[];
  candidates: Omit<CanvasCandidate, "before" | "after">[];
  preview: Record<string, string>;
}
