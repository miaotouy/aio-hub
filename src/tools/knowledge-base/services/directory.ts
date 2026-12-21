import { invoke } from "@/platform/native/core";
import type { KnowledgeLibrary } from "../../../shared/knowledge/types";

let initialization: Promise<void> | null = null;

export function ensureKnowledgeInitialized(): Promise<void> {
  if (!initialization) {
    initialization = invoke<void>("knowledge_initialize").catch((error) => {
      initialization = null;
      throw error;
    });
  }
  return initialization;
}

export async function listKnowledgeLibraries(): Promise<KnowledgeLibrary[]> {
  await ensureKnowledgeInitialized();
  return invoke<KnowledgeLibrary[]>("knowledge_list_libraries");
}
