import type { KnowledgeApplicationContext } from "../../../backend/knowledge/application";
import { listAuthorizedKnowledgeLibraries } from "./access";

export function listKnowledgeForAgent(context: KnowledgeApplicationContext) {
  return listAuthorizedKnowledgeLibraries(context.access);
}
