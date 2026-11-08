// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  CanvasMetadata,
  CanvasListItem,
} from "../../tools/web-canvas/types";
import type {
  CanvasTemplateDef,
  TemplateSource,
} from "../../tools/web-canvas/types/template";
export interface CanvasTemplateOption extends CanvasTemplateDef {
  key: string;
  source: TemplateSource;
  revision: string;
}
export interface CanvasProjectSnapshot {
  canvasId: string;
  metadata: CanvasMetadata;
  revision: string;
  indexRevision: string;
  health: NonNullable<CanvasListItem["health"]>;
  error?: string;
}
export interface CanvasProjectRecovery {
  operationId: string;
  canvasId: string;
  name: string;
  status: "deleted" | "interrupted" | "conflict" | "checkpoint";
  message: string;
  canRestore: boolean;
  canInspect?: boolean;
  revision?: string;
}
export interface CanvasProjectCatalog {
  projects: CanvasListItem[];
  revision: string;
  issues: string[];
  recovery: CanvasProjectRecovery[];
}
export interface CanvasProjectReceipt {
  canvasId: string;
  deleted: boolean;
  metadata?: CanvasMetadata;
}
