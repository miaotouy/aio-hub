import { createKnowledgeReferenceValidator } from "../../../shared/knowledge/reference";
import { listKnowledgeForAgent } from "./application";

export {
  createKnowledgeReference,
  normalizeKnowledgeReference,
} from "../../../shared/knowledge/reference";

export const validateKnowledgeReferenceForAgent =
  createKnowledgeReferenceValidator(listKnowledgeForAgent);
