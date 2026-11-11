import type { MacroRegistry } from "../../../../backend/chat/macro-engine/runtime/registry";
import { listKnowledgeLibraries } from "../../../knowledge-base/services/service";
import { registerKnowledgeMacros as register } from "../../../../backend/chat/macro-engine/macros/knowledge-runtime";
export function registerKnowledgeMacros(registry: MacroRegistry): void {
  register(registry, { loadLibraries: listKnowledgeLibraries });
}
