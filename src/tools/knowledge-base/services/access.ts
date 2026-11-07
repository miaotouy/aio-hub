import { listKnowledgeLibraries } from "./service";
import { listAuthorizedKnowledgeLibraries as listAuthorized } from "../core/access";
import type { AgentKnowledgeAccess, KnowledgeLibrary } from "../types";
export * from "../core/access";
export function listAuthorizedKnowledgeLibraries(
  access: AgentKnowledgeAccess | undefined,
  loadLibraries: () => Promise<KnowledgeLibrary[]> = listKnowledgeLibraries
) {
  return listAuthorized(access, loadLibraries);
}
