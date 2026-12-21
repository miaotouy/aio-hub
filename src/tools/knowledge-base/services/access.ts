import { listKnowledgeLibraries } from "./directory";
import { listAuthorizedKnowledgeLibraries as listAuthorized } from "../../../shared/knowledge/access";
import type {
  AgentKnowledgeAccess,
  KnowledgeLibrary,
} from "../../../shared/knowledge/types";
export * from "../../../shared/knowledge/access";
export function listAuthorizedKnowledgeLibraries(
  access: AgentKnowledgeAccess | undefined,
  loadLibraries: () => Promise<KnowledgeLibrary[]> = listKnowledgeLibraries
) {
  return listAuthorized(access, loadLibraries);
}
