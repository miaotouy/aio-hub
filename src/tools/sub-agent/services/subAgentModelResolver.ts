import { useLlmProfiles } from "@/composables/useLlmProfiles";
import type { ChatAgent } from "@/tools/agent-manager/types/agent";
import {
  resolveSubAgentModelFromProfiles,
  type SubAgentResolveContext,
} from "../core/modelResolver";
export type {
  SubAgentResolveContext,
  ResolvedModelTarget,
} from "../core/modelResolver";
export function resolveSubAgentModel(
  targetAgent: ChatAgent,
  context?: SubAgentResolveContext
) {
  return resolveSubAgentModelFromProfiles(
    targetAgent,
    useLlmProfiles().enabledProfiles.value,
    context
  );
}
