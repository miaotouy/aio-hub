// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  AGENT_COPY_TOOL,
  type AgentCopyResult,
} from "@/shared/runtime/agent-copies";
import { executeAgentTask } from "./agentPrivateAssetClient";
export const copyAgentInBackground = (id: string, expectedRevision: number) =>
  executeAgentTask<AgentCopyResult>(AGENT_COPY_TOOL, "copy", {
    id,
    expectedRevision,
  });
