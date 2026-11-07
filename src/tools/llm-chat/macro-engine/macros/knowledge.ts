import type { MacroRegistry } from "../MacroRegistry";
import { listKnowledgeLibraries } from "../../../knowledge-base/services/service";
import { registerKnowledgeMacros as register } from "./knowledge-runtime";
export function registerKnowledgeMacros(registry: MacroRegistry): void {
  register(registry, { loadLibraries: listKnowledgeLibraries });
}
