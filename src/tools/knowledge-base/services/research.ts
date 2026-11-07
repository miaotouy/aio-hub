import { createKnowledgeResearch } from "../core/research";
import {
  authorizeKnowledgeLibraryScope,
  readKnowledgeForAgent,
  searchKnowledgeForAgent,
} from "./application";
export * from "../core/research";
export const { runKnowledgeResearch, createKnowledgeResearchTask } =
  createKnowledgeResearch({
    authorizeKnowledgeLibraryScope,
    readKnowledgeForAgent,
    searchKnowledgeForAgent,
  });
