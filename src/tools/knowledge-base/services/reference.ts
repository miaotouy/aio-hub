import { createKnowledgeReferenceService } from "../core/reference";
import { listKnowledgeForAgent, searchKnowledgeForAgent } from "./application";
import { runKnowledgeResearch } from "./research";
export * from "../core/reference";
export const {
  validateKnowledgeReferenceForAgent,
  executeKnowledgeReferenceSearch,
  executeKnowledgeReferenceResearch,
} = createKnowledgeReferenceService({
  listKnowledgeForAgent,
  searchKnowledgeForAgent,
  runKnowledgeResearch,
});
