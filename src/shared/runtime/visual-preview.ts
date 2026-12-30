// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  PreviewArtifact,
  PreviewEnvironment,
} from "../chat/preview-artifacts";

import type { Activity, AppearanceBook, Interaction } from "../chat/appearance";
export interface AppearanceSample {
  book: AppearanceBook;
  images: Record<string, string>;
  activity: Activity;
  interactions: Interaction[];
}
export type PreviewContent =
  | { kind: "appearance"; sample: AppearanceSample; dark: boolean; themeVariables: Record<string, string> }
  | {
      kind: "chat";
      artifact: PreviewArtifact;
      environment: PreviewEnvironment;
      themeVariables: Record<string, string>;
    }
  | { kind: "canvas"; canvasId: string; revision: string };
export interface VisualPreviewJob {
  id: string;
  width: number;
  height: number;
  maxDimension: number;
  content: PreviewContent;
}
export type VisualPreviewResult = { id: string } & (
  { image: string; warnings: string[] } | { error: string }
);
export interface VisualPreviewQueue {
  active: string[];
  jobs: VisualPreviewJob[];
}
export const PREVIEW_BLOCK_HEIGHT = 2400;
export const PREVIEW_TIMEOUT_MS = 15_000;
