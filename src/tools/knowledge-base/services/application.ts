import { createKnowledgeApplication } from "../../../backend/knowledge/application";
import {
  listKnowledgeLibraries,
  listKnowledgeChunks,
  searchKnowledgeDetailed,
} from "./service";
export type { KnowledgeApplicationContext } from "../../../backend/knowledge/application";
export const {
  resolveKnowledgeApplicationContext,
  listKnowledgeForAgent,
  parseKnowledgeToolSearchRequest,
  authorizeKnowledgeLibraryScope,
  searchKnowledgeForAgent,
  parseKnowledgeToolReadRequest,
  readKnowledgeForAgent,
} = createKnowledgeApplication({
  listLibraries: listKnowledgeLibraries,
  listKnowledgeChunks,
  searchKnowledgeDetailed,
});
