// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const AGENT_PRESET_ASSET_TOOL = "agent-preset-assets";
export interface AgentPresetAssetResult {
  id: string;
  revision: number;
  directory: string | null;
  resources: number;
}
