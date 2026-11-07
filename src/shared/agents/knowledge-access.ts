import type { AgentKnowledgeAccess } from "../../tools/knowledge-base/types";

export const DEFAULT_AGENT_KNOWLEDGE_ACCESS: AgentKnowledgeAccess = {
  enabled: false,
  allowedLibraryIds: [],
  allowSearchAll: false,
  allowDocumentRead: false,
  allowResearch: false,
};

export function normalizeAgentKnowledgeAccess(
  access?: Partial<AgentKnowledgeAccess>
): AgentKnowledgeAccess {
  return {
    ...DEFAULT_AGENT_KNOWLEDGE_ACCESS,
    ...access,
    allowedLibraryIds: Array.from(
      new Set(
        (access?.allowedLibraryIds ?? []).map((id) => id.trim()).filter(Boolean)
      )
    ),
  };
}
