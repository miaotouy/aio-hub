// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { inject, type InjectionKey, type Ref } from "vue";
import type {
  AgentEditorLocation,
  AgentEditorSectionId,
} from "@/presentation/agent-editor";

export interface AgentEditorNavigation {
  activeSection: Readonly<Ref<AgentEditorSectionId>>;
  navigateTo: (location: AgentEditorLocation) => void | Promise<void>;
}
export const agentEditorNavigationKey: InjectionKey<AgentEditorNavigation> =
  Symbol("agent-editor-navigation");
export function useAgentEditorNavigation() {
  return inject(agentEditorNavigationKey)!;
}
