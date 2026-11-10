// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  AGENT_PRESET_ASSET_TOOL,
  type AgentPresetAssetResult,
} from "@/shared/runtime/agent-preset-assets";
import { executeAgentTask } from "./agentPrivateAssetClient";
export const importPresetAssetsInBackground = (
  id: string,
  expectedRevision: number
) =>
  executeAgentTask<AgentPresetAssetResult>(AGENT_PRESET_ASSET_TOOL, "import", {
    id,
    expectedRevision,
  });
