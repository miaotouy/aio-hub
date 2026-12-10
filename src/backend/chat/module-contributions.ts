// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatAgent } from "../../shared/agents/types";
import type { ContextProcessor } from "../../shared/chat/pipeline/types";
import type { BackendServices } from "../services";
import { createVcpChatContribution } from "../vcp/chat-contribution";

export interface ChatModuleContribution {
  processors: ContextProcessor[];
  sources: { id: string; generate(agent: ChatAgent): string }[];
}
export function createChatModuleContributions(
  backend: BackendServices
): ChatModuleContribution {
  const modules = [createVcpChatContribution(backend)];
  return {
    processors: modules.flatMap((module) => module.processors),
    sources: modules.flatMap((module) => module.sources),
  };
}
