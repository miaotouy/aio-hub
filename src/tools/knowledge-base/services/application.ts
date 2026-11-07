import { createKnowledgeApplication } from "../core/application";
import {
  listKnowledgeLibraries,
  listKnowledgeChunks,
  searchKnowledgeDetailed,
} from "./service";
export type { KnowledgeApplicationContext } from "../core/application";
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
