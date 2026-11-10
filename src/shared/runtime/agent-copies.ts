// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const AGENT_COPY_TOOL = "agent-copies";
export interface AgentCopyResult {
  sourceId: string;
  id: string;
  revision: number;
  name: string;
  displayName: string;
  directory: string;
}
