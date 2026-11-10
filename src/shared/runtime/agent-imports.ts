// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue } from "./tools";
import type { AgentAssetRestoreFile } from "./agent-assets";
export const AGENT_IMPORT_TOOL = "agent-imports";
export interface AgentImportEntry {
  mode: "create" | "update" | "merge" | "overwrite";
  config: Record<string, JsonValue>;
  target?: { id: string; revision: number };
  name?: string;
  profileId?: string;
  modelId?: string;
  worldbooks: { name?: string; content: JsonValue; normalize: boolean }[];
  files: AgentAssetRestoreFile[];
}
export interface AgentImportResult {
  pending: { index: number; name: string }[];
  saved: {
    index: number;
    id: string;
    name: string;
    revision: number;
    directory: string | null;
    worldbookIds: string[];
  }[];
  failed: {
    index: number;
    name: string;
    message: string;
    id?: string;
    directory?: string | null;
    worldbookIds?: string[];
  }[];
}
