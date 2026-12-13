// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ManualGuide } from "../shared/manual/types";

/** Shared by UI registration and the manual compiler; runtime views stay in .presentation.ts. */
export interface ToolPageMetadata {
  name: string;
  path: string;
  description?: string;
  searchAliases?: string[];
  category?: string | string[];
  version: string;
  /** Defaults to main-only, matching the tool window policy. */
  runMode?: "main-only" | "any";
  manual?: ManualGuide;
}

export interface ToolDefinition extends ToolPageMetadata {
  id: string;
}
