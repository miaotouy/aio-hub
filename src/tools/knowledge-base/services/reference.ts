import { createKnowledgeReferenceService } from "../../../shared/knowledge/reference";
import { listKnowledgeForAgent, searchKnowledgeForAgent } from "./application";
import { runKnowledgeResearch } from "./research";
export * from "../../../shared/knowledge/reference";
export const {
  validateKnowledgeReferenceForAgent,
  executeKnowledgeReferenceSearch,
  executeKnowledgeReferenceResearch,
} = createKnowledgeReferenceService({
  listKnowledgeForAgent,
  searchKnowledgeForAgent,
  runKnowledgeResearch,
});
