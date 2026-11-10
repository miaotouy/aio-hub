// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const AGENT_ASSET_TOOL = "agent-assets";
export const AGENT_ASSET_MAX_BYTES = 256 * 1024 * 1024;
export const AGENT_ASSET_CHUNK_BYTES = 2 * 1024 * 1024;
export interface AgentPrivateAssetInfo {
  filename: string;
  path: string;
  size: number;
  mimeType: string;
  thumbnailPath?: string;
  warning?: string;
}
export interface AgentAssetUpload {
  token: string;
  offset: number;
}
export type AgentAssetSource =
  { kind: "path"; path: string } | { kind: "upload"; token: string };
export interface AgentAssetImport {
  agentId: string;
  fileName: string;
  customId?: string;
  source: AgentAssetSource;
}
export interface AgentAssetRemoval {
  removed: string[];
  failed: { path: string; message: string }[];
}

export const AGENT_ASSET_RESTORE_INPUT = "agent-import.bin";
export interface AgentAssetRestoreFile {
  path: string;
  offset: number;
  size: number;
}
export interface AgentAssetRestoreResult {
  directory: string | null;
  changes: import("../agents/resource-references").AgentResourceChange[];
}
