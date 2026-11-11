import { createKnowledgeResearch } from "../../../backend/knowledge/research";
import {
  authorizeKnowledgeLibraryScope,
  readKnowledgeForAgent,
  searchKnowledgeForAgent,
} from "./application";
export * from "../../../backend/knowledge/research";
export const { runKnowledgeResearch, createKnowledgeResearchTask } =
  createKnowledgeResearch({
    authorizeKnowledgeLibraryScope,
    readKnowledgeForAgent,
    searchKnowledgeForAgent,
  });
