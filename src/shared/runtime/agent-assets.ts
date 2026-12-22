// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const AGENT_ASSET_TOOL = "agent-assets";
export const AGENT_ASSET_MAX_BYTES = 256 * 1024 * 1024;
export const AGENT_ASSET_READ_BYTES = 2 * 1024 * 1024;
export const AGENT_ASSET_INPUT_DIRECTORY = "tmp/agent-asset-inputs";
export interface AgentAssetFileVersion {
  path: string;
  version: string;
}
export interface AgentAssetSourceInfo extends AgentAssetFileVersion {
  size: number;
  mimeType: string;
}
export interface AgentPrivateAssetInfo {
  filename: string;
  path: string;
  size: number;
  mimeType: string;
  thumbnailPath?: string;
  version?: string;
  thumbnailVersion?: string;
  warning?: string;
}
export interface AgentAssetSource {
  kind: "path";
  path: string;
}
export interface AgentAssetImport {
  agentId: string;
  fileName: string;
  customId?: string;
  source: AgentAssetSource;
  sourceVersion?: string;
}
export interface AgentAssetRemoval {
  removed: string[];
  failed: { path: string; message: string }[];
}

export interface AgentAssetRestoreFile {
  path: string;
  offset: number;
  size: number;
}
export interface AgentAssetRestoreResult {
  directory: string | null;
  changes: import("../agents/resource-references").AgentResourceChange[];
}
