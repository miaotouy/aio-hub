// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { InjectionKey, Ref } from "vue";

export interface GraphMessageActionsContext {
  sessionId?: string;
  readonly: boolean;
  floating: boolean;
  open: (messageId: string, event: Event) => void;
}
export const graphMessageActionsKey: InjectionKey<
  Ref<GraphMessageActionsContext>
> = Symbol("graph-message-actions");
